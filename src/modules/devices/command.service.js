import db from '../../shared/db/drizzle';
import commandRepository from './command.repository';
import collarRepository from './collar.repository';
import firmwareRepository from './firmware.repository';
import zoneRepository from '../monitoring/zone.repository';

import AppError from '../../shared/errors/AppError';
import { boardOf } from './board.constants';
import { REQUEUE_RESULTS, ANSWERED_RESULTS, GATEWAY_32_COMMANDS } from '../telemetry/rf.constants';
import {
  chooseGateway, POLL_AFTER_S, COMMAND_SETTLE_MS, SIGNAL_WINDOW_MS,
} from './commandRouting';
import { FACTORY_PARAMS } from './collarParams.constants';
import haversine from '../../shared/utils/positionHelper';
import runInOrder from '../../shared/utils/runInOrder';

const SUCCESS_RESULTS = ['ok', 'duplicate'];

// A zone that fits in the collar
const ZONE_MIN_POINTS = 3;
const ZONE_MAX_POINTS = 16;
// The collar stores vertices as offsets from the first one
const ZONE_MAX_RADIUS_M = 36000;

// assignCode commands in the response to a join
const MAX_ASSIGN_CODES = 4;
// Frames of the gateway queue each command takes
const ZONE_FRAMES = 5;
const framesOf = (target) => (target.type === 'zone' ? ZONE_FRAMES : 1);
// The gateway retries for up to ~1 h (10 collar transmissions). Without a result after this,
// the gateway probably lost its queue (reboot): deliver again, it ignores ids already queued.
const REDELIVER_AFTER_MS = 2 * 60 * 60 * 1000;

// When a target is handed again (see commandRepository's deliverable)
function deliveryWindow(now = Date.now()) {
  return {
    redeliverBefore: new Date(now - REDELIVER_AFTER_MS),
    settledBefore: new Date(now - COMMAND_SETTLE_MS),
  };
}

// The targets go to this gateway. One that another gateway had is recalled from it (it gets it in
// its cancel list), so the collar doesn't get it twice.
async function handTo(targets, gateway, tx) {
  const ids = targets.map((t) => t.id);

  await commandRepository.addRecalls(
    targets
      .filter((t) => t.gatewayId && t.gatewayId !== gateway.id)
      .map((t) => ({ commandTargetId: t.id, gatewayId: t.gatewayId })),
    tx,
  );
  await commandRepository.removeRecalls(ids, gateway.id, tx);
  await commandRepository.markDelivered(ids, gateway.id, tx);
}

function invalid(message) {
  return new AppError('INVALID_COMMAND', 400, message);
}

// The zone must fit in the collar (vertex count, distance from the first vertex)
async function buildZonePayload({ zone, zoneId }) {
  const zoneEntity = await zoneRepository.findById(zoneId);

  if (!zoneEntity) {
    throw new AppError('ZONE_NOT_FOUND', 404);
  }

  const { points } = zoneEntity;

  if (points.length < ZONE_MIN_POINTS || points.length > ZONE_MAX_POINTS) {
    throw invalid(`a collar zone must have ${ZONE_MIN_POINTS}..${ZONE_MAX_POINTS} vertices (has ${points.length})`);
  }

  const [first] = points;
  const toPosition = ([latitude, longitude]) => ({ location: { latitude, longitude } });

  const tooFar = points.some(
    (point) => haversine(toPosition(first), toPosition(point)) > ZONE_MAX_RADIUS_M,
  );

  if (tooFar) {
    throw invalid(`every vertex must be within ${ZONE_MAX_RADIUS_M / 1000} km of the first one`);
  }

  // Snapshot: the zone can be edited later, the command keeps what was sent
  return { zone, zoneId: zoneEntity.id, points };
}

// The firmware to install for each board of the collars: the version asked for or, without it, the
// latest of each board. Every board needs it with its binary, or the whole command is refused.
async function buildOtaPayload({ version }, collarList) {
  const boards = [...new Set(collarList.map(boardOf))].sort();

  const found = await runInOrder(boards, async (boardVersion) => {
    const firmware = version
      ? await firmwareRepository.findByVersion(version, boardVersion)
      : await firmwareRepository.findLatest(boardVersion);

    return { boardVersion, firmware: firmware?.filename ? firmware : null };
  });

  const missing = found.filter((f) => !f.firmware).map((f) => f.boardVersion);

  if (missing.length > 0) {
    const collarCodes = collarList.filter((c) => missing.includes(boardOf(c))).map((c) => c.code);

    const what = version ? `firmware ${version}` : 'firmware';

    throw new AppError(
      'FIRMWARE_NOT_AVAILABLE',
      422,
      `no ${what} with its binary for board ${missing.join(', ')} (collars ${collarCodes.join(', ')})`,
    );
  }

  return {
    version: version ?? null,
    firmwares: found.map(({ boardVersion, firmware }) => ({
      boardVersion,
      firmwareId: firmware.id,
      code: firmware.code,
      version: firmware.version,
      size: firmware.size,
      md5: firmware.md5,
      sha256: firmware.sha256,
    })),
  };
}

// Firmware of an OTA command for the board of the collar. Commands before boards have a single
// one, for the prototype.
function otaFirmwareFor(payload, collar) {
  if (!payload.firmwares) {
    return { ...payload, boardVersion: boardOf({}) };
  }

  return payload.firmwares.find((f) => f.boardVersion === boardOf(collar)) ?? null;
}

async function buildPayload(type, body, collarList) {
  switch (type) {
    case 'params':
      return { params: body.params };

    case 'zone':
      return buildZonePayload(body);

    case 'zoneClear':
      return { zone: body.zone };

    case 'ota':
      return buildOtaPayload(body, collarList);

    default:
      return null;
  }
}

// Command as the gateway expects it. id: command target id, used to report the result.
function toGatewayCommand(target, collar) {
  const { payload } = target;
  const command = {
    id: target.id,
    collar: collar.code,
    type: target.type,
  };

  switch (target.type) {
    case 'params':
      return { ...command, params: payload.params };

    case 'zone':
      return { ...command, zone: payload.zone, points: payload.points };

    case 'zoneClear':
      return { ...command, zone: payload.zone };

    case 'ota': {
      const firmware = otaFirmwareFor(payload, collar);

      return {
        ...command,
        version: firmware.code,
        boardVersion: firmware.boardVersion,
        size: firmware.size,
        md5: firmware.md5,
        sha256: firmware.sha256,
      };
    }

    // The fence program of its group, which the gateway_32 downloads (GET /api/rf/programs);
    // version 0 deletes the program of the collar
    case 'program':
      return payload.version === 0
        ? { ...command, version: 0 }
        : {
          ...command,
          group: payload.group,
          version: payload.version,
          size: payload.size,
          sha256: payload.sha256,
        };

    // Sequence numbers the server missed, for the collar to transmit again
    case 'resend':
      return { ...command, seqs: payload.seqs };

    // The collar has no code yet: the gateway addresses it by mac
    case 'assignCode':
      return {
        ...command,
        collar: 0,
        mac: payload.mac,
        code: payload.code,
      };

    default:
      return command;
  }
}

const commandService = {

  // body validated by commandValidator: { type, target, ...fields of the type }
  async create(body, userId) {
    const { type, target } = body;
    const collarIds = target === 'all' ? null : target.collarIds;

    return db.transaction(async (tx) => {
      let collarList;

      if (collarIds) {
        collarList = await collarRepository.findByIds(collarIds, tx);

        if (collarList.length !== collarIds.length) {
          throw new AppError('COLLAR_NOT_FOUND', 404);
        }
      } else {
        collarList = await collarRepository.findAll({}, tx);

        if (collarList.length === 0) {
          throw new AppError('COLLAR_NOT_FOUND', 404);
        }
      }

      // The OTA depends on the boards of the collars
      const payload = await buildPayload(type, body, collarList);

      const command = await commandRepository.create({
        type,
        payload,
        target: collarIds ? 'collars' : 'all',
        createdBy: userId,
      }, tx);

      const targets = await commandRepository.createTargets(
        collarList.map((collar) => ({
          commandId: command.id,
          collarId: collar.id,
        })),
        tx,
      );

      return { ...command, targets };
    });
  },

  // Sent to a collar that joined: the code it must use from now on. The collar repeats join
  // until it gets it, so an open command with the same code and mac is not created again.
  // A command the server creates by itself for one collar (a fence program, a resend)
  async createForCollar(collarId, type, payload, tx = db) {
    const command = await commandRepository.create({
      type,
      payload,
      target: 'collars',
      createdBy: null,
    }, tx);

    await commandRepository.createTargets([{ commandId: command.id, collarId }], tx);
    return command;
  },

  async createAssignCode(collar, tx = db) {
    const open = await commandRepository.findOpenTarget(collar.id, 'assignCode', tx);

    if (open && open.payload.code === collar.code && open.payload.mac === collar.mac) {
      return;
    }

    // Outdated (code or mac edited since): if already delivered, the gateway drops it
    // through the cancel list
    if (open) {
      await commandRepository.cancel(open.commandId, tx);
    }

    const command = await commandRepository.create({
      type: 'assignCode',
      payload: { mac: collar.mac, code: collar.code },
      target: 'collars',
      createdBy: null,
    }, tx);

    await commandRepository.createTargets([{
      commandId: command.id,
      collarId: collar.id,
    }], tx);
  },

  async get(id) {
    const command = await commandRepository.findById(id);

    if (!command) {
      return null;
    }

    const targets = await commandRepository.findTargetsByCommand(id);

    return { ...command, targets };
  },

  async getAll(options) {
    return commandRepository.findAll(options);
  },

  async cancel(id) {
    return db.transaction(async (tx) => {
      const command = await commandRepository.findById(id, tx);

      if (!command) {
        throw new AppError('COMMAND_NOT_FOUND', 404);
      }

      const targets = await commandRepository.findTargetsByCommand(id, tx);

      if (command.canceledAt || targets.every((t) => t.status === 'done')) {
        throw new AppError('COMMAND_FINISHED', 409);
      }

      await commandRepository.cancel(id, tx);

      return {
        ...await commandRepository.findById(id, tx),
        targets: await commandRepository.findTargetsByCommand(id, tx),
      };
    });
  },

  // Downlink in the response to POST /api/rf. collar: the one that transmitted (null if unknown or
  // its frame was damaged); join: it asked for its code. Only the code goes here (the collar is
  // addressed by mac, through the gateway that heard the join); the other commands are handed in a
  // poll, once every gateway that heard the collar has posted it: pollAfter tells the gateway when.
  // cancel: ids queued in this gateway whose command was canceled. relayed: forwarded by a
  // repeater.
  async getForMessage(collar, gateway, { join = false, relayed = false } = {}) {
    const window = deliveryWindow();

    return db.transaction(async (tx) => {
      let targets = [];
      let pollAfter = null;

      // A message forwarded by a repeater: the gateway can't answer the collar that way. Only the
      // cancellations, which are of its queue.
      const canAnswer = collar && !relayed;

      if (canAnswer && join) {
        targets = await commandRepository.findDeliverable(collar.id, {
          ...window, limit: MAX_ASSIGN_CODES, type: 'assignCode',
        }, tx);
        await handTo(targets, gateway, tx);
      } else if (canAnswer
        && await commandRepository.hasPollable(collar.id, gateway, window, tx)) {
        pollAfter = POLL_AFTER_S;
      }

      return {
        commands: targets.map((t) => toGatewayCommand(t, collar)),
        cancel: await commandRepository.findToCancel(gateway.id, tx),
        pollAfter,
      };
    });
  },

  // Downlink for the poll of a gateway: the commands of the collars it serves, as many as fit in
  // its queue (queueFree frames). Each collar is served by the gateway that hears it best (the
  // average signal of its receptions in the last hour), and an OTA by the best one that supports
  // it; the one that served it last keeps it unless another is clearly better. A gateway not
  // chosen gets nothing: the commands went to another one.
  async getForPoll(gateway, { queueFree }) {
    const now = Date.now();
    const window = deliveryWindow(now);
    const heardSince = new Date(now - SIGNAL_WINDOW_MS);

    return db.transaction(async (tx) => {
      const pollable = await commandRepository.findPollable(gateway, { ...window, heardSince }, tx);

      const collarIds = [...new Set(pollable.map((t) => t.collarId))];
      const receptions = await commandRepository.findReceptions(
        [...new Set(pollable.map((t) => t.collarCode))],
        { since: heardSince, settledBefore: window.settledBefore },
        tx,
      );
      const lastGateways = await commandRepository.findLastGateways(collarIds, tx);

      // A target whose gateway missed the collar goes to another one
      const lostBy = (target) => (target.holderMissed ? target.gatewayId : null);

      const chosen = new Map();
      const servedHere = (target) => {
        const gateway32 = GATEWAY_32_COMMANDS.includes(target.type);
        const lost = lostBy(target);
        const key = `${target.collarId}:${gateway32}:${lost}`;

        if (!chosen.has(key)) {
          const heard = receptions.filter((r) => r.collarCode === target.collarCode
            && (!gateway32 || r.supportsOta) && r.gatewayId !== lost);
          chosen.set(key, chooseGateway(heard, lastGateways.get(target.collarId)));
        }

        return chosen.get(key) === gateway.id;
      };

      const candidates = await commandRepository.lockDeliverable(
        pollable.filter(servedHere).map((t) => t.id),
        window,
        tx,
      );

      // What fits in the queue, in order (a zone that doesn't fit leaves room for smaller ones)
      let free = queueFree;
      const targets = candidates.filter((target) => {
        if (framesOf(target) > free) {
          return false;
        }
        free -= framesOf(target);
        return true;
      });

      const collarList = await collarRepository.findByIds(
        [...new Set(targets.map((t) => t.collarId))],
        tx,
      );
      const collarById = new Map(collarList.map((c) => [c.id, c]));

      // An OTA without a firmware for the board of the collar (its board changed after the
      // command was created) is not sent: the collar would refuse the binary anyway
      const canSend = (t) => t.type !== 'ota'
        || Boolean(otaFirmwareFor(t.payload, collarById.get(t.collarId)));
      const deliverable = targets.filter(canSend);
      const unsupported = targets.filter((t) => !canSend(t));

      await commandRepository.completeTargets(unsupported.map((t) => t.id), 'unsupported', tx);
      await handTo(deliverable, gateway, tx);

      return {
        commands: deliverable.map((t) => toGatewayCommand(t, collarById.get(t.collarId))),
        cancel: await commandRepository.findToCancel(gateway.id, tx),
      };
    });
  },

  // results: [{ id, result }] reported by a gateway, validated by commandValidator.
  // Unknown or finished ids are ignored, and so are those handed to another gateway; a repeated id
  // keeps its first result. REQUEUE_RESULTS: the gateway dropped it, pending again (not a result).
  // A command recalled from this gateway (moved to another one): it no longer has it, so it stops
  // getting it in its cancel list. If it had delivered it before (the collar answered,
  // ANSWERED_RESULTS), its result counts, and the command is recalled from the new gateway so the
  // collar doesn't run it twice.
  async reportResults(results, gatewayId) {
    const resultById = new Map();
    results.forEach(({ id, result }) => {
      if (!resultById.has(id)) {
        resultById.set(id, result);
      }
    });

    return db.transaction(async (tx) => {
      const recalled = await commandRepository.removeRecalls([...resultById.keys()], gatewayId, tx);
      const answeredBefore = new Set();
      recalled.forEach((id) => {
        if (ANSWERED_RESULTS.includes(resultById.get(id))) {
          answeredBefore.add(id);
        } else {
          resultById.delete(id);
        }
      });

      const dropped = [...resultById]
        .filter(([, result]) => REQUEUE_RESULTS.includes(result))
        .map(([id]) => id);
      dropped.forEach((id) => resultById.delete(id));

      const requeued = await commandRepository.requeue(dropped, gatewayId, tx);

      // One update per distinct result (and whether the gateway must still have it)
      const groups = new Map();
      resultById.forEach((result, id) => {
        const anyGateway = answeredBefore.has(id);
        const key = `${result}:${anyGateway}`;
        const group = groups.get(key) ?? { result, anyGateway, ids: [] };
        group.ids.push(id);
        groups.set(key, group);
      });

      const completedLists = await runInOrder(
        [...groups.values()],
        ({ result, anyGateway, ids }) => commandRepository.completeTargets(
          ids,
          result,
          tx,
          anyGateway ? {} : { gatewayId },
        ),
      );
      const completed = completedLists.flat();
      const completedIds = new Set(completed.map((t) => t.id));

      // Answered through the previous gateway: the one that has it now must drop it
      await commandRepository.addRecalls(
        completed
          .filter((t) => answeredBefore.has(t.id) && t.gatewayId && t.gatewayId !== gatewayId)
          .map((t) => ({ commandTargetId: t.id, gatewayId: t.gatewayId })),
        tx,
      );

      // Accepted params changes: merged into each collar's params, in the reported order
      const targets = await commandRepository.findTargetsByIds([...completedIds], tx);
      const targetById = new Map(targets.map((t) => [t.id, t]));
      const paramChanges = [...resultById]
        .filter(([id, result]) => completedIds.has(id) && SUCCESS_RESULTS.includes(result))
        .map(([id]) => targetById.get(id))
        .filter((t) => t.type === 'params' || t.type === 'resetParams');

      const collarList = await collarRepository.findByIds(
        [...new Set(paramChanges.map((t) => t.collarId))],
        tx,
      );
      const paramsByCollar = new Map(collarList.map((c) => [c.id, c.params]));

      paramChanges.forEach((target) => {
        if (!paramsByCollar.has(target.collarId)) {
          return;
        }

        paramsByCollar.set(target.collarId, target.type === 'params'
          ? { ...FACTORY_PARAMS, ...paramsByCollar.get(target.collarId), ...target.payload.params }
          : { ...FACTORY_PARAMS });
      });

      await runInOrder([...paramsByCollar], ([collarId, params]) => (
        collarRepository.update(collarId, { params, updatedAt: new Date() }, tx)
      ));

      return { updated: completedIds.size, requeued: requeued.length };
    });
  },

};

export default commandService;
