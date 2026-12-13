/* eslint-disable no-bitwise, no-use-before-define -- masks and bytes of the file of the collar;
   build checks what it built with parse, below */
// Fence program of a group of collars (firmware 6): the binary file the collar loads, and the rules
// that say which fence holds at each moment. The same logic as the collar (fence_program.cpp) and
// its reference (collar_proto/tools/fence_program.py): the results must be exactly the same, see
// test/fixtures/fence_vectors.json.
//
// Definition (as fence_program.py takes it):
//   { version, group, tzMin, defaultFence,
//     zones: [{ points: [[lat, lon], ...], origin?: [lat, lon] }],
//     fences: [[zoneIndex, ...], ...],
//     rules: [{ kind, fence, from: 'HH:MM', to, transitionMin?, corridor?, ...params of its kind }]
//   }

import crypto from 'node:crypto';

export const MAGIC = 'CVP1';
export const MAX_ZONES = 32;
export const MAX_FENCES = 32;
export const MAX_RULES = 48;
export const MIN_VERTICES = 3;
export const MAX_VERTICES = 16;
export const MAX_TRANSITION_MIN = 720;
export const NONE = 255;
const HEADER_LEN = 16;
const ZONE_HEADER_LEN = 9;
const RULE_LEN = 16;
export const MAX_SIZE = HEADER_LEN + MAX_ZONES * (ZONE_HEADER_LEN + MAX_VERTICES * 4)
  + MAX_FENCES * 4 + MAX_RULES * RULE_LEN;
// A vertex is an int16 offset from the origin of its zone, in 1e-5 °
export const MAX_OFFSET_E5 = 32767;

const EPOCH_UNIX = 1577836800; // 2020-01-01 00:00 UTC, a Wednesday
const DAY_S = 86400;

export const RULE_KINDS = {
  daily: 0, weekdays: 1, monthDays: 2, cycle: 3, dates: 4,
};

export class FenceProgramError extends Error {}

// Degrees to 1e-5 °, rounded to the nearest, the halves away from 0 (Math.round rounds -0.5 up)
export function e5(degrees) {
  const r = Math.floor(Math.abs(degrees) * 100000 + 0.5);
  return degrees < 0 ? -r : r;
}

// 'YYYY-MM-DD' to days since 2020-01-01
export function dayOf(date) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) / 1000 - EPOCH_UNIX) / DAY_S);
}

// Days since 2020-01-01 to 'YYYY-MM-DD'
export function dateOf(day) {
  return new Date((EPOCH_UNIX + day * DAY_S) * 1000).toISOString().slice(0, 10);
}

// 'HH:MM' to minutes
export function minutesOf(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// 0 = Sunday
export function weekday(day) {
  return (day + 3) % 7;
}

// ------------------------------------------------------------ building

function ruleParams(rule, kind) {
  const params = Buffer.alloc(6);

  if (kind === RULE_KINDS.weekdays) {
    params[0] = rule.days.reduce((mask, d) => mask | (1 << d), 0);
  } else if (kind === RULE_KINDS.monthDays) {
    // >>> 0: day 32 would set the sign bit (rejected by parse)
    params.writeUInt32BE(rule.days.reduce((mask, d) => (mask | (1 << (d - 1))) >>> 0, 0));
  } else if (kind === RULE_KINDS.cycle) {
    params.writeUInt16BE(dayOf(rule.start), 0);
    params[2] = rule.length;
    params[3] = rule.fromDay;
    params[4] = rule.toDay;
  } else if (kind === RULE_KINDS.dates) {
    params.writeUInt16BE(dayOf(rule.fromDate), 0);
    params.writeUInt16BE(dayOf(rule.toDate), 2);
  }

  return params;
}

// The file of a definition. Throws FenceProgramError if it isn't valid (as the collar would reject
// it) or a value doesn't fit.
export function build(program) {
  const { zones, fences, rules = [] } = program;
  const parts = [];

  try {
    const header = Buffer.alloc(HEADER_LEN);
    header.write(MAGIC, 0, 'ascii');
    header.writeUInt16BE(program.version, 4);
    header.writeUInt8(program.group, 6);
    header.writeInt16BE(program.tzMin ?? -180, 7);
    header.writeUInt8(program.defaultFence ?? 0, 9);
    header.writeUInt8(zones.length, 10);
    header.writeUInt8(fences.length, 11);
    header.writeUInt8(rules.length, 12);
    parts.push(header);

    zones.forEach((zone) => {
      const { points } = zone;
      const [lat0, lon0] = zone.origin ?? points[0];
      const originLat = e5(lat0);
      const originLon = e5(lon0);
      const buffer = Buffer.alloc(ZONE_HEADER_LEN + 4 * points.length);

      buffer.writeUInt8(points.length, 0);
      buffer.writeInt32BE(originLat, 1);
      buffer.writeInt32BE(originLon, 5);
      points.forEach(([lat, lon], i) => {
        buffer.writeInt16BE(e5(lat) - originLat, ZONE_HEADER_LEN + 4 * i);
        buffer.writeInt16BE(e5(lon) - originLon, ZONE_HEADER_LEN + 4 * i + 2);
      });
      parts.push(buffer);
    });

    fences.forEach((zoneIndexes) => {
      const buffer = Buffer.alloc(4);
      buffer.writeUInt32BE(zoneIndexes.reduce((mask, z) => (mask | (1 << z)) >>> 0, 0));
      parts.push(buffer);
    });

    rules.forEach((rule) => {
      const kind = RULE_KINDS[rule.kind];
      if (kind === undefined) {
        throw new FenceProgramError(`unknown rule kind ${rule.kind}`);
      }

      const buffer = Buffer.alloc(RULE_LEN);
      buffer.writeUInt8(kind, 0);
      buffer.writeUInt8(rule.fence, 1);
      buffer.writeUInt16BE(minutesOf(rule.from ?? '00:00'), 2);
      buffer.writeUInt16BE(minutesOf(rule.to ?? '00:00'), 4);
      buffer.writeUInt16BE(rule.transitionMin ?? 0, 6);
      buffer.writeUInt8(rule.corridor ?? NONE, 8);
      ruleParams(rule, kind).copy(buffer, 10);
      parts.push(buffer);
    });
  } catch (err) {
    if (err instanceof FenceProgramError) {
      throw err;
    }
    // A value out of the range of its field (Buffer throws RangeError)
    throw new FenceProgramError(err.message);
  }

  const data = Buffer.concat(parts);
  parse(data);
  return data;
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// ------------------------------------------------------------ reading

function fail(reason) {
  throw new FenceProgramError(reason);
}

// The program in a file, checked as the collar does
export function parse(data) {
  if (data.length < HEADER_LEN || data.length > MAX_SIZE
    || data.toString('ascii', 0, 4) !== MAGIC) {
    fail('header');
  }

  const program = {
    version: data.readUInt16BE(4),
    group: data.readUInt8(6),
    tz: data.readInt16BE(7),
    defaultFence: data.readUInt8(9),
  };
  const zoneCount = data.readUInt8(10);
  const fenceCount = data.readUInt8(11);
  const ruleCount = data.readUInt8(12);

  if (!program.version || !program.group || program.tz < -720 || program.tz > 840) {
    fail('version, group or time zone');
  }
  if (zoneCount < 1 || zoneCount > MAX_ZONES || fenceCount < 1 || fenceCount > MAX_FENCES
    || ruleCount > MAX_RULES || program.defaultFence >= fenceCount) {
    fail('counts');
  }

  let offset = HEADER_LEN;
  program.zones = [];
  for (let z = 0; z < zoneCount; z += 1) {
    if (offset + ZONE_HEADER_LEN > data.length) fail('length');
    const n = data.readUInt8(offset);
    if (n < MIN_VERTICES || n > MAX_VERTICES) fail('vertices');
    if (offset + ZONE_HEADER_LEN + 4 * n > data.length) fail('length');

    const vertices = [];
    for (let i = 0; i < n; i += 1) {
      const at = offset + ZONE_HEADER_LEN + 4 * i;
      vertices.push([data.readInt16BE(at), data.readInt16BE(at + 2)]);
    }
    program.zones.push({
      originLat: data.readInt32BE(offset + 1),
      originLon: data.readInt32BE(offset + 5),
      vertices,
    });
    offset += ZONE_HEADER_LEN + 4 * n;
  }

  program.fences = [];
  for (let f = 0; f < fenceCount; f += 1) {
    if (offset + 4 > data.length) fail('length');
    const mask = data.readUInt32BE(offset);
    if (mask === 0 || (zoneCount < 32 && mask >>> zoneCount)) fail('fence');
    program.fences.push(mask);
    offset += 4;
  }

  if (offset + ruleCount * RULE_LEN !== data.length) fail('length');

  program.rules = [];
  for (let i = 0; i < ruleCount; i += 1) {
    const q = data.subarray(offset + i * RULE_LEN, offset + (i + 1) * RULE_LEN);
    const rule = {
      kind: q[0],
      fence: q[1],
      from: q.readUInt16BE(2),
      to: q.readUInt16BE(4),
      transition: q.readUInt16BE(6),
      corridor: q[8],
      params: Buffer.from(q.subarray(10, 16)),
    };
    const { kind, params } = rule;

    if (kind > 4 || rule.fence >= fenceCount || rule.from >= 1440 || rule.to >= 1440
      || rule.transition > MAX_TRANSITION_MIN) {
      fail(`rule ${i}`);
    }
    if (rule.corridor !== NONE && rule.corridor >= fenceCount) fail(`corridor ${i}`);
    if (kind === RULE_KINDS.weekdays && !(params[0] > 0 && params[0] < 0x80)) fail('weekdays');
    if (kind === RULE_KINDS.monthDays) {
      const mask = params.readUInt32BE(0);
      if (mask === 0 || mask & 0x80000000) fail('month days');
    }
    if (kind === RULE_KINDS.cycle && (params[2] === 0 || params[3] > params[4]
      || params[4] >= params[2])) {
      fail('cycle');
    }
    if (kind === RULE_KINDS.dates && params.readUInt16BE(0) > params.readUInt16BE(2)) fail('dates');

    program.rules.push(rule);
  }

  return program;
}

// ------------------------------------------------------------ evaluation

function dayMatches(rule, day) {
  const { kind, params } = rule;

  switch (kind) {
    case RULE_KINDS.daily:
      return true;
    case RULE_KINDS.weekdays:
      return Boolean(params[0] & (1 << weekday(day)));
    case RULE_KINDS.monthDays: {
      const dayOfMonth = new Date((EPOCH_UNIX + day * DAY_S) * 1000).getUTCDate();
      return Boolean(params.readUInt32BE(0) & (1 << (dayOfMonth - 1)));
    }
    case RULE_KINDS.cycle: {
      const start = params.readUInt16BE(0);
      const length = params[2];
      const position = (day - start) % length;
      return day >= start && params[3] <= position && position <= params[4];
    }
    case RULE_KINDS.dates:
      return params.readUInt16BE(0) <= day && day <= params.readUInt16BE(2);
    default:
      return false;
  }
}

function ruleActive(rule, day, minute) {
  const { from, to } = rule;

  if (from === to) {
    return dayMatches(rule, day);
  }
  if (from < to) {
    return from <= minute && minute < to && dayMatches(rule, day);
  }
  // Crosses midnight: it holds by the day it starts
  if (minute >= from) {
    return dayMatches(rule, day);
  }
  return minute < to && day > 0 && dayMatches(rule, day - 1);
}

// The rule that holds (the highest kind; with the same kind, the first one), or null
function winner(program, day, minute) {
  let best = null;

  program.rules.forEach((rule, i) => {
    if (ruleActive(rule, day, minute) && (best === null || rule.kind > program.rules[best].kind)) {
      best = i;
    }
  });

  return best;
}

// Local seconds since 2020-01-01 of a Unix time; null before that
export function localSeconds(program, unix) {
  const seconds = unix - EPOCH_UNIX + program.tz * 60;
  return seconds >= 0 ? seconds : null;
}

// Unix time of local seconds
export function unixOf(program, local) {
  return local + EPOCH_UNIX - program.tz * 60;
}

// The fence that holds at a moment (local seconds), and the transition toward the next one, if it
// is under way: `fence` holds, shrinking toward toFence ∪ corridor until endLocal
export function evaluate(program, local) {
  const day = Math.floor(local / DAY_S);
  const minute = Math.floor((local % DAY_S) / 60);
  const w = winner(program, day, minute);

  const active = {
    fence: w === null ? program.defaultFence : program.rules[w].fence,
    rule: w === null ? NONE : w,
    transition: false,
    toFence: NONE,
    corridor: NONE,
    toRule: NONE,
    startLocal: 0,
    endLocal: 0,
  };

  let best = null;
  program.rules.forEach((rule, i) => {
    if (rule.transition === 0 || rule.fence === active.fence) {
      return;
    }

    const startMin = rule.from === rule.to ? 0 : rule.from;
    [0, 1].forEach((k) => {
      const d = day + k;
      const start = d * DAY_S + startMin * 60;

      if (start <= local || start - local > rule.transition * 60) return;
      if (!dayMatches(rule, d) || winner(program, d, startMin) !== i) return;
      if (best !== null && start >= best) return;

      best = start;
      Object.assign(active, {
        transition: true,
        toFence: rule.fence,
        corridor: rule.corridor,
        toRule: i,
        startLocal: start - rule.transition * 60,
        endLocal: start,
      });
    });
  });

  return active;
}

// How far the transition went, 0..1 (1 = finished)
export function progress(active, local) {
  if (!active.transition || active.endLocal <= active.startLocal) {
    return 1;
  }
  const done = (local - active.startLocal) / (active.endLocal - active.startLocal);
  return Math.min(1, Math.max(0, done));
}

// The day of a program (date 'YYYY-MM-DD', local) minute by minute, as segments: what holds from
// `from` to `to` (local 'HH:MM', the last one to '24:00'), with the transitions
export function dayTimeline(program, date) {
  const day = dayOf(date);
  const segments = [];
  const key = (a) => [a.fence, a.rule, a.transition, a.toFence, a.corridor].join(':');
  const hhmm = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

  for (let minute = 0; minute < 1440; minute += 1) {
    const active = evaluate(program, day * DAY_S + minute * 60);
    const last = segments[segments.length - 1];

    if (last && last.key === key(active)) {
      last.toMinute = minute + 1;
    } else {
      segments.push({
        key: key(active), fromMinute: minute, toMinute: minute + 1, active,
      });
    }
  }

  return segments.map(({ fromMinute, toMinute, active }) => ({
    from: hhmm(fromMinute),
    to: hhmm(toMinute),
    fence: active.fence,
    rule: active.rule === NONE ? null : active.rule,
    transition: active.transition
      ? { toFence: active.toFence, corridor: active.corridor === NONE ? null : active.corridor }
      : null,
  }));
}

// Every transition of the rules from `fromDay` to `toDay` (days since 2020-01-01): the fence it
// comes from (the one that holds just before it starts), the one it goes to and the corridor.
// Distinct combinations only.
export function transitions(program, fromDay, toDay) {
  const found = new Map();

  program.rules.forEach((rule, i) => {
    if (rule.transition === 0) return;
    const startMin = rule.from === rule.to ? 0 : rule.from;

    for (let d = fromDay; d <= toDay; d += 1) {
      if (dayMatches(rule, d) && winner(program, d, startMin) === i) {
        const start = d * DAY_S + startMin * 60;
        const before = start - rule.transition * 60 - 1;
        const fromFence = before >= 0 ? evaluate(program, before).fence : program.defaultFence;

        if (fromFence !== rule.fence) {
          const corridor = rule.corridor === NONE ? null : rule.corridor;
          const k = `${i}:${fromFence}`;
          if (!found.has(k)) {
            found.set(k, {
              rule: i, fromFence, toFence: rule.fence, corridor, date: dateOf(d),
            });
          }
        }
      }
    }
  });

  return [...found.values()];
}
