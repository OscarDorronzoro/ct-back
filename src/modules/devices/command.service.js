import db from '../../shared/db/drizzle';
import commandRepository from './command.repository';
import collarRepository from './collar.repository';
import firmwareRepository from './firmware.repository';
import zoneRepository from '../monitoring/zone.repository';

import AppError from '../../shared/errors/AppError';
import { boardOf } from './board.constants';
import { FACTORY_PARAMS } from './collarParams.constants';
import haversine from '../../shared/utils/positionHelper';
import runInOrder from '../../shared/utils/runInOrder';

const SUCCESS_RESULTS = ['ok', 'duplicate'];

// A zone that fits in the collar
const ZONE_MIN_POINTS = 3;
const ZONE_MAX_POINTS = 16;
// The collar stores vertices as offsets from the first one
const ZONE_MAX_RADIUS_M = 36000;

// The gateway queue holds 16 frames in total (a zone takes 5)
const MAX_COMMANDS_PER_RESPONSE = 4;
// The gateway retries for up to ~1 h (10 collar transmissions). Without a result after this,
// the gateway probably lost its queue (reboot): deliver again, it ignores ids already queued.
const REDELIVER_AFTER_MS = 2 * 60 * 60 * 1000;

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

  // Downlink for the response to POST /api/rf.
  // commands: pending commands of the collar that just transmitted.
  // cancel: ids queued in this gateway whose command was canceled.
  async getForGateway(collar, gatewayId, options = {}) {
    return db.transaction(async (tx) => {
      let gatewayCommands = [];

      if (collar) {
        const targets = await commandRepository.findDeliverable(collar.id, {
          redeliverBefore: new Date(Date.now() - REDELIVER_AFTER_MS),
          limit: MAX_COMMANDS_PER_RESPONSE,
          type: options.type,
        }, tx);

        // An OTA without a firmware for the board of the collar (its board changed after the
        // command was created) is not sent: the collar would refuse the binary anyway
        const canSend = (t) => t.type !== 'ota' || Boolean(otaFirmwareFor(t.payload, collar));
        const deliverable = targets.filter(canSend);
        const unsupported = targets.filter((t) => !canSend(t));

        await commandRepository.completeTargets(unsupported.map((t) => t.id), 'unsupported', tx);
        await commandRepository.markDelivered(deliverable.map((t) => t.id), gatewayId, tx);

        gatewayCommands = deliverable.map((target) => toGatewayCommand(target, collar));
      }

      const cancel = await commandRepository.findToCancel(gatewayId, tx);

      return { commands: gatewayCommands, cancel };
    });
  },

  // results: [{ id, result }] reported by a gateway, validated by commandValidator.
  // Unknown or finished ids are ignored; a repeated id keeps its first result.
  async reportResults(results) {
    const resultById = new Map();
    results.forEach(({ id, result }) => {
      if (!resultById.has(id)) {
        resultById.set(id, result);
      }
    });

    return db.transaction(async (tx) => {
      // One update per distinct result
      const idsByResult = new Map();
      resultById.forEach((result, id) => {
        idsByResult.set(result, [...(idsByResult.get(result) ?? []), id]);
      });

      const completedLists = await runInOrder(
        [...idsByResult],
        ([result, ids]) => commandRepository.completeTargets(ids, result, tx),
      );
      const completedIds = new Set(completedLists.flat().map((t) => t.id));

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

      return { updated: completedIds.size };
    });
  },

};

export default commandService;
