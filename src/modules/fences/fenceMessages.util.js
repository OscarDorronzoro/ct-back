// Extended messages of the collar about its fence program (collar_proto/PROTOCOL.md, "Extendido 2"
// and "Extendido 3"). extData: hex, as the gateway sends it.

export const EXT_TYPES = {
  PROGRAM_STATUS: 2,
  FENCE_EVENT: 3,
};

// Result of the extended 2
export const PROGRAM_RESULTS = [
  'report', 'loaded', 'alreadyLoaded', 'noConnection', 'httpError', 'downloadFailed',
  'hashMismatch', 'invalidFile', 'deleted',
];
// The download of the program failed
const FAILED_RESULTS = ['noConnection', 'httpError', 'downloadFailed', 'hashMismatch', 'invalidFile'];

// Bits of the state byte (extended 2 and 3)
export const PROGRAM_STATE = {
  MANUAL: 1, // the manual fence (zone commands) holds, over the program
  TIME_VALID: 2,
  TRANSITION: 4,
  PENDING: 8, // a program to download
};
const ZONE_STATES = ['inside', 'watching', 'outside'];

const NONE = 255;

/* eslint-disable no-bitwise -- bytes of the collar protocol */
function state(byte) {
  return {
    state: byte,
    manual: Boolean(byte & PROGRAM_STATE.MANUAL),
    timeValid: Boolean(byte & PROGRAM_STATE.TIME_VALID),
    transition: Boolean(byte & PROGRAM_STATE.TRANSITION),
    pending: Boolean(byte & PROGRAM_STATE.PENDING),
    zone: ZONE_STATES[(byte >> 4) & 3] ?? null,
  };
}
/* eslint-enable no-bitwise */

const bytes = (extData) => (typeof extData === 'string' && /^([0-9a-f]{2})*$/i.test(extData)
  ? Buffer.from(extData, 'hex')
  : null);

// Extended 2: the program the collar has and what holds now. null if it isn't one.
export function decodeProgramStatus(extData) {
  const b = bytes(extData);
  if (!b || b.length < 8) {
    return null;
  }

  return {
    result: PROGRAM_RESULTS[b[0]] ?? `unknown${b[0]}`,
    group: b[1],
    version: b.readUInt16BE(2),
    fence: b[4] === NONE ? null : b[4],
    rule: b[6] === NONE ? null : b[6],
    attempts: b[7],
    ...state(b[5]),
  };
}

// Extended 3: an exit the collar confirmed, or the return. null if it isn't one.
export function decodeFenceEvent(extData) {
  const b = bytes(extData);
  if (!b || b.length < 6 || (b[0] !== 1 && b[0] !== 2)) {
    return null;
  }

  return {
    event: b[0] === 1 ? 'exit' : 'return',
    // null: the manual fence
    fence: b[1] === NONE ? null : b[1],
    // Of the average that decided, positive inside
    distanceM: b.readInt16BE(2),
    buzzerS: b[4],
    ...state(b[5]),
  };
}

// The program of a collar for the app: none (its group has none and it has none), upToDate,
// pending (on its way: a command or a download), error (the download failed), outdated (another
// one, or never reported). reported: the latest extended 2 (decodeProgramStatus); current: the
// latest version of its group (or null); open: the program command on its way (or null).
export function programStatusSummary(reported, current, open) {
  const has = reported ? { group: reported.group, version: reported.version } : null;
  const upToDate = current
    ? has?.group === current.groupId && has?.version === current.version
    : !has || has.version === 0;

  if (upToDate && !open) {
    return current ? 'upToDate' : 'none';
  }
  if (open || reported?.pending) {
    return 'pending';
  }
  if (FAILED_RESULTS.includes(reported?.result)) {
    return 'error';
  }
  return 'outdated';
}
