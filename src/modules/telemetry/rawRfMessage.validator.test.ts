import { describe, it, expect } from 'vitest';

import rawRfMessageValidator from './rawRfMessage.validator';

const message = {
  collarId: 12, latitude: -32.97, longitude: -61.21, type: 'pos', integrity: 'ok',
};

describe('rawRfMessageValidator', () => {
  it('takes the message of the gateway, with the reception time when it has no clock', () => {
    const before = Date.now();
    const parsed = rawRfMessageValidator.parse(message);

    expect(parsed.collarId).toBe(12);
    expect(parsed.recordedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('reads the time of the message when it comes', () => {
    const parsed = rawRfMessageValidator.parse({ ...message, recordedAt: '2026-10-24T12:00:00Z' });

    expect(parsed.recordedAt).toEqual(new Date('2026-10-24T12:00:00Z'));
  });

  it('keeps the fields of each message type (they go to data)', () => {
    const parsed = rawRfMessageValidator.parse({ ...message, type: 'join', mac: 'aabbcc001122' });

    expect(parsed).toMatchObject({ mac: 'aabbcc001122' });
  });

  it('takes the messages without a position: boot, diag or a position without fix', () => {
    const diag = { collarId: 12, type: 'diag', integrity: 'ok' };

    expect(rawRfMessageValidator.safeParse(diag).success).toBe(true);
    expect(rawRfMessageValidator.safeParse({
      ...message, type: 'boot', latitude: null, longitude: null,
    }).success).toBe(true);
  });

  it('takes null in the fields the gateway has no value for', () => {
    const parsed = rawRfMessageValidator.safeParse({
      ...message, hdop: null, voltage: null, rssi: null, snr: null, seq: null, raw: null,
    });

    expect(parsed.success).toBe(true);
  });

  it('takes a damaged frame with values out of range, dropping them', () => {
    const parsed = rawRfMessageValidator.parse({
      ...message, integrity: 'bad', collarId: 900, latitude: 512.7, seq: 99999, crc: false, rssi: -81,
    });

    expect(parsed).toMatchObject({ integrity: 'bad', collarId: 0, rssi: -81 });
    expect(parsed.latitude).toBeUndefined();
    expect(parsed.seq).toBeUndefined();
    expect(parsed.crc).toBeUndefined();
  });

  it('names the invalid field of an intact frame', () => {
    const result = rawRfMessageValidator.safeParse({ ...message, latitude: 512.7 });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(['latitude']);
  });

  it.each([
    ['a negative collar', { collarId: -1 }],
    ['a collar that is not an integer', { collarId: 1.5 }],
    ['a collar code over 255', { collarId: 256 }],
    ['a latitude out of range', { latitude: -91 }],
    ['a longitude that is not a number', { longitude: 'west' }],
    ['a date that is not ISO', { recordedAt: '24/10/2026' }],
    ['a raw frame that is not hex', { raw: 'zz' }],
    ['a sequence out of range', { seq: 40000 }],
  ])('rejects %s', (_, change) => {
    expect(rawRfMessageValidator.safeParse({ ...message, ...change }).success).toBe(false);
  });
});
