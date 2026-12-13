import { describe, it, expect } from 'vitest';

import { decodeProgramStatus, decodeFenceEvent, programStatusSummary } from './fenceMessages.util';

describe('decodeProgramStatus', () => {
  it('reads the program of the collar and what holds now', () => {
    // Loaded (1), group 3, version 258, fence 2, state: time valid + transition + watching, rule
    // 255 (the default fence), 1 attempt
    expect(decodeProgramStatus('010301020216ff01')).toEqual({
      result: 'loaded',
      group: 3,
      version: 258,
      fence: 2,
      rule: null,
      attempts: 1,
      state: 0x16,
      manual: false,
      timeValid: true,
      transition: true,
      pending: false,
      zone: 'watching',
    });
  });

  it('is null for data that is not one', () => {
    expect(decodeProgramStatus('0102')).toBeNull();
    expect(decodeProgramStatus('zz')).toBeNull();
  });
});

describe('decodeFenceEvent', () => {
  it('reads an exit and a return', () => {
    expect(decodeFenceEvent('0101ffe70022')).toMatchObject({
      event: 'exit', fence: 1, distanceM: -25, buzzerS: 0, zone: 'outside',
    });
    expect(decodeFenceEvent('02ff000c2d02')).toMatchObject({
      event: 'return', fence: null, distanceM: 12, buzzerS: 45, zone: 'inside',
    });
    expect(decodeFenceEvent('030100000000')).toBeNull();
  });
});

describe('programStatusSummary', () => {
  const current = { groupId: 3, version: 2 };
  const reported = (version: number, extra: object = {}) => ({
    group: 3, version, pending: false, result: 'report', ...extra,
  });

  it('tells whether the collar has the program of its group', () => {
    expect(programStatusSummary(reported(2), current, null)).toBe('upToDate');
    expect(programStatusSummary(reported(1), current, { id: 1 })).toBe('pending');
    expect(programStatusSummary(reported(1, { pending: true }), current, null)).toBe('pending');
    expect(programStatusSummary(reported(1, { result: 'hashMismatch' }), current, null)).toBe('error');
    expect(programStatusSummary(reported(1), current, null)).toBe('outdated');
    expect(programStatusSummary(null, null, null)).toBe('none');
  });
});
