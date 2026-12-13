import db from '../../shared/db/drizzle';
import fenceProgramRepository from './fenceProgram.repository';
import groupRepository from '../livestock/group.repository';
import commandRepository from '../devices/command.repository';
import commandService from '../devices/command.service';

import AppError from '../../shared/errors/AppError';
import { EVENT_TYPES } from '../telemetry/rf.constants';
import {
  build, parse, sha256, e5, dayOf, dayTimeline, transitions, localSeconds,
  FenceProgramError, MAX_ZONES, MIN_VERTICES, MAX_VERTICES, MAX_OFFSET_E5,
} from './fenceProgram.util';
import { programStatusSummary } from './fenceMessages.util';

// The group of the file is one byte
const MAX_GROUP_ID = 255;
const MAX_VERSION = 65535;
// Zones that touch, within the rounding of the file (1e-5 °, about 1 m) and a bit more
const TOUCH_TOLERANCE_M = 2;
// Transitions checked: those of the next year (and of the date rules, up to 5 years)
const CHECK_DAYS = 366;
const MAX_CHECK_DAYS = 5 * 366;
// A collar that reported another program gets it again at most this often (a file it can't load
// would be sent forever)
const RESEND_AFTER_MS = 6 * 60 * 60 * 1000;

const EMPTY_DRAFT = {
  tzMin: -180, fences: [], defaultFence: null, rules: [],
};

const issue = (code, params = {}) => ({ code, ...params });

// Zones of the file, in order of first use by the fences
function zoneIdsOf(draft) {
  return [...new Set(draft.fences.flatMap((f) => f.zoneIds))];
}

function checkZone(zone) {
  const issues = [];
  const n = zone.points.length;

  if (n < MIN_VERTICES || n > MAX_VERTICES) {
    issues.push(issue('ZONE_VERTICES', { zoneId: zone.id, name: zone.name, vertices: n }));
  }

  const [lat0, lon0] = zone.points[0];
  const far = zone.points.some(([lat, lon]) => Math.abs(e5(lat) - e5(lat0)) > MAX_OFFSET_E5
    || Math.abs(e5(lon) - e5(lon0)) > MAX_OFFSET_E5);
  if (far) {
    issues.push(issue('ZONE_TOO_LARGE', { zoneId: zone.id, name: zone.name }));
  }

  if (!zone.valid) {
    issues.push(issue('ZONE_SELF_INTERSECTING', { zoneId: zone.id, name: zone.name }));
  }

  return issues;
}

// The definition of the file (fenceProgram.util) of a draft, and what keeps it from being
// published. version, group: of the file.
async function compile(groupId, draft, version, tx) {
  const issues = [];
  const zoneIds = zoneIdsOf(draft);
  const found = await fenceProgramRepository.findZones(zoneIds, tx);
  const zoneById = new Map(found.map((z) => [z.id, z]));

  if (groupId > MAX_GROUP_ID) {
    issues.push(issue('GROUP_ID_TOO_HIGH', { groupId, max: MAX_GROUP_ID }));
  }
  if (draft.fences.length === 0) {
    issues.push(issue('NO_FENCES'));
  }
  if (zoneIds.length > MAX_ZONES) {
    issues.push(issue('TOO_MANY_ZONES', { count: zoneIds.length, max: MAX_ZONES }));
  }

  zoneIds.forEach((id) => {
    const zone = zoneById.get(id);
    issues.push(...(zone ? checkZone(zone) : [issue('ZONE_NOT_FOUND', { zoneId: id })]));
  });

  if (draft.fences.length > 0
    && (draft.defaultFence === null || draft.defaultFence >= draft.fences.length)) {
    issues.push(issue('DEFAULT_FENCE_MISSING'));
  }

  draft.rules.forEach((rule, i) => {
    if (rule.fence >= draft.fences.length) {
      issues.push(issue('RULE_FENCE_MISSING', { rule: i }));
    }
    if (rule.corridor !== null && rule.corridor >= draft.fences.length) {
      issues.push(issue('RULE_CORRIDOR_MISSING', { rule: i }));
    }
  });

  if (issues.length > 0) {
    return { issues, definition: null };
  }

  const indexOf = new Map(zoneIds.map((id, i) => [id, i]));
  const definition = {
    version,
    group: groupId,
    tzMin: draft.tzMin,
    defaultFence: draft.defaultFence,
    zones: zoneIds.map((id) => ({ points: zoneById.get(id).points })),
    fences: draft.fences.map((f) => f.zoneIds.map((id) => indexOf.get(id))),
    rules: draft.rules.map(({ name: _name, ...rule }) => rule),
  };

  let data;
  try {
    data = build(definition);
  } catch (err) {
    if (err instanceof FenceProgramError) {
      return { issues: [issue('FILE_INVALID', { reason: err.message })], definition: null };
    }
    throw err;
  }

  // A transition shrinks the fence it comes from toward the next one (and the corridor): they
  // must touch, or the cows would have to cross outside
  const program = parse(data);
  const today = dayOf(new Date().toISOString().slice(0, 10));
  const lastDate = draft.rules.filter((r) => r.kind === 'dates')
    .reduce((last, r) => Math.max(last, dayOf(r.toDate)), today + CHECK_DAYS);
  const found2 = transitions(program, today, Math.min(lastDate, today + MAX_CHECK_DAYS));

  // eslint-disable-next-line no-restricted-syntax
  for (const t of found2) {
    const from = draft.fences[t.fromFence].zoneIds;
    const to = [...draft.fences[t.toFence].zoneIds,
      ...(t.corridor === null ? [] : draft.fences[t.corridor].zoneIds)];
    // eslint-disable-next-line no-await-in-loop
    if (!await fenceProgramRepository.zonesTouch(from, to, TOUCH_TOLERANCE_M, tx)) {
      issues.push(issue('TRANSITION_NOT_TOUCHING', {
        rule: t.rule,
        fromFence: t.fromFence,
        toFence: t.toFence,
        corridor: t.corridor,
        date: t.date,
      }));
    }
  }

  return {
    issues, definition, data, zoneIds, zoneById,
  };
}

const samePayload = (a, b) => (a?.version ?? 0) === (b?.version ?? 0)
  && (a?.version === 0 || a?.group === b?.group);

function payloadOf(desired) {
  return desired?.version
    ? {
      group: desired.groupId, version: desired.version, size: desired.size, sha256: desired.sha256,
    }
    : { version: 0 };
}

async function group404(groupId, tx) {
  const group = await groupRepository.findById(groupId, tx);
  if (!group) {
    throw new AppError('GROUP_NOT_FOUND', 404);
  }
  return group;
}

const fenceProgramService = {

  // The program of a group: the draft and what keeps it from being published, the published
  // versions, and the collars of the group with the program each one has
  async get(groupId) {
    return db.transaction(async (tx) => {
      await group404(groupId, tx);
      const row = await fenceProgramRepository.findDraft(groupId, tx);
      const draft = row?.draft ?? EMPTY_DRAFT;
      const versions = await fenceProgramRepository.findVersions(groupId, tx);
      const { issues } = await compile(groupId, draft, 1, tx);

      return {
        draft,
        updatedAt: row?.updatedAt ?? null,
        issues,
        versions,
        collars: await fenceProgramService.collarsOf(groupId, versions[0] ?? null, tx),
      };
    });
  },

  // Collars of the group and the state of their program: the latest one they reported and the
  // command on its way, if any
  async collarsOf(groupId, current, tx = db) {
    const collars = await fenceProgramRepository.findCollarsOfGroup(groupId, tx);
    const ids = collars.map((c) => c.collarId);
    const statuses = await fenceProgramRepository.findLastStatuses(
      ids,
      EVENT_TYPES.PROGRAM_STATUS,
      tx,
    );

    // One after another: a transaction is one connection
    const result = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const collar of collars) {
      // eslint-disable-next-line no-await-in-loop
      const open = await commandRepository.findOpenTarget(collar.collarId, 'program', tx);
      const reported = statuses.get(collar.collarId) ?? null;
      result.push({
        ...collar,
        reported: reported && { ...reported.metadata, reportedAt: reported.occurredAt },
        pending: open && {
          commandId: open.commandId, version: open.payload.version, status: open.status,
        },
        summary: programStatusSummary(reported?.metadata, current, open),
      });
    }

    return result;
  },

  async saveDraft(groupId, draft, userId) {
    return db.transaction(async (tx) => {
      await group404(groupId, tx);
      const row = await fenceProgramRepository.saveDraft(groupId, draft, userId, tx);
      const { issues } = await compile(groupId, draft, 1, tx);
      return { draft: row.draft, updatedAt: row.updatedAt, issues };
    });
  },

  // What holds each part of a day (local date, today by default), with the draft
  async preview(groupId, date) {
    const row = await fenceProgramRepository.findDraft(groupId);
    if (!row) {
      throw new AppError('PROGRAM_NOT_FOUND', 404);
    }

    // The group doesn't matter for the preview (a group above 255 can't be published, though)
    const { issues, data } = await compile(Math.min(groupId, MAX_GROUP_ID), row.draft, 1, db);
    if (!data) {
      throw new AppError('PROGRAM_INVALID', 422, 'PROGRAM_INVALID', { issues });
    }

    const program = parse(data);
    const local = localSeconds(program, Math.floor(Date.now() / 1000));
    const day = date ?? new Date((local + 1577836800) * 1000).toISOString().slice(0, 10);

    return { date: day, segments: dayTimeline(program, day) };
  },

  // A new version of the program, from the draft, sent to every collar of the group
  async publish(groupId, userId) {
    return db.transaction(async (tx) => {
      await group404(groupId, tx);
      const row = await fenceProgramRepository.findDraft(groupId, tx);
      if (!row) {
        throw new AppError('PROGRAM_NOT_FOUND', 404);
      }

      const versions = await fenceProgramRepository.findVersions(groupId, tx);
      const version = (versions[0]?.version ?? 0) + 1;
      if (version > MAX_VERSION) {
        throw new AppError('PROGRAM_VERSIONS_EXHAUSTED', 409);
      }

      const { draft } = row;
      const compiled = await compile(groupId, draft, version, tx);
      const { issues } = compiled;

      // A collar runs one program: a cow can't be in two groups with one
      const others = await fenceProgramRepository.findCowsInOtherPrograms(groupId, tx);
      if (others.length > 0) {
        issues.push(issue('COWS_IN_OTHER_PROGRAM', { cows: others }));
      }

      if (issues.length > 0) {
        throw new AppError('PROGRAM_INVALID', 422, 'PROGRAM_INVALID', { issues });
      }

      const { data, zoneIds, zoneById } = compiled;
      const created = await fenceProgramRepository.createVersion({
        groupId,
        version,
        // What the collar's messages mean: fence n of the file, zone n of the file
        definition: {
          tzMin: draft.tzMin,
          defaultFence: draft.defaultFence,
          zones: zoneIds.map((id) => {
            const { name, points } = zoneById.get(id);
            return { id, name, points };
          }),
          fences: draft.fences,
          rules: draft.rules,
        },
        file: data,
        size: data.length,
        sha256: sha256(data),
        publishedBy: userId,
      }, tx);

      const collarIds = await fenceProgramRepository.findCollarIdsOfGroup(groupId, tx);
      const sent = await fenceProgramService.syncCollars(collarIds, tx);

      return { version: created, commands: sent };
    });
  },

  // The program stops: its collars get version 0 (they delete it)
  async delete(groupId) {
    return db.transaction(async (tx) => {
      await group404(groupId, tx);
      const collarIds = await fenceProgramRepository.findCollarIdsOfGroup(groupId, tx);
      const row = await fenceProgramRepository.delete(groupId, tx);
      if (!row) {
        throw new AppError('PROGRAM_NOT_FOUND', 404);
      }
      await fenceProgramService.syncCollars(collarIds, tx);
    });
  },

  // File for the gateway_32
  async getFile(groupId, version) {
    return fenceProgramRepository.findVersion(groupId, version);
  },

  // Collars of these cows now: call before and after changing their collars or groups, and sync
  // both (syncCollars)
  async collarIdsOfCows(cowIds, tx = db) {
    return fenceProgramRepository.findCollarIdsOfCows(cowIds, tx);
  },

  // A cow can be in one group with a program at most (a collar runs one)
  async checkGroups(groupIds, tx = db) {
    const withProgram = await fenceProgramRepository.findGroupsWithProgram(groupIds, tx);
    if (withProgram.length > 1) {
      throw new AppError('COW_IN_TWO_PROGRAMS', 409);
    }
  },

  // Each collar gets the program it must have now (that of the group of its cow, or none: version
  // 0), unless it already got it or is getting it. A command on its way with another program is
  // canceled. Returns how many commands were created.
  async syncCollars(collarIds, tx = db) {
    const unique = [...new Set(collarIds)];
    const desired = await fenceProgramRepository.findDesired(unique, tx);
    let created = 0;

    // eslint-disable-next-line no-restricted-syntax
    for (const d of desired) {
      // eslint-disable-next-line no-await-in-loop
      if (await fenceProgramService.sendIfNeeded(d.collarId, payloadOf(d), tx)) {
        created += 1;
      }
    }

    return created;
  },

  async sendIfNeeded(collarId, payload, tx, { force = false } = {}) {
    const open = await commandRepository.findOpenTarget(collarId, 'program', tx);
    if (open && samePayload(open.payload, payload)) {
      return false;
    }

    if (!open && !force) {
      const last = await commandRepository.findLastTarget(collarId, 'program', tx);
      // Nothing to delete in a collar that never got a program; the same one again only if the
      // collar reports it doesn't have it (statusReported)
      if ((!last && payload.version === 0)
        || (last && !last.canceledAt && samePayload(last.payload, payload))) {
        return false;
      }
    }

    if (open) {
      await commandRepository.cancel(open.commandId, tx);
    }

    await commandService.createForCollar(collarId, 'program', payload, tx);
    return true;
  },

  // The collar reported its program (extended 2): if it isn't the one it must have and it isn't
  // downloading one, it gets it again (at most every RESEND_AFTER_MS)
  async statusReported(collarId, status, tx = db) {
    const [desired] = await fenceProgramRepository.findDesired([collarId], tx);
    if (!desired) {
      return false;
    }

    const payload = payloadOf(desired);
    const has = { group: status.group, version: status.version };
    if (samePayload(has, payload) || status.pending) {
      return false;
    }

    // A collar without a program and nothing to have: nothing to do
    if (payload.version === 0 && status.version === 0) {
      return false;
    }

    if (await commandRepository.findOpenTarget(collarId, 'program', tx)) {
      return false;
    }

    const last = await commandRepository.findLastTarget(collarId, 'program', tx);
    if (last && samePayload(last.payload, payload)
      && Date.now() - new Date(last.createdAt).getTime() < RESEND_AFTER_MS) {
      return false;
    }

    return fenceProgramService.sendIfNeeded(collarId, payload, tx, { force: true });
  },

  // Name of fence n of the program a collar reported (version), for the events
  async fenceName(groupId, version, fence, tx = db) {
    if (!groupId || !version) {
      return null;
    }
    const found = await fenceProgramRepository.findVersion(groupId, version, tx);
    return found?.definition.fences[fence]?.name ?? null;
  },

};

export default fenceProgramService;
