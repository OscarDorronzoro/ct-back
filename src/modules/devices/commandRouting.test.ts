import { describe, it, expect } from 'vitest';

import { chooseGateway } from './commandRouting';

// SNR alone: -17 dB is 0, 6 dB is 100 (about 4.3 points per dB)
const heard = (gatewayId: number, snr: number | null) => ({ gatewayId, rssi: null, snr });

describe('chooseGateway', () => {
  it('chooses none when no gateway heard the collar', () => {
    expect(chooseGateway([], 1)).toBeNull();
  });

  it('chooses the gateway with the best average signal, not the best single reception', () => {
    const receptions = [heard(1, 5), heard(1, -15), heard(2, 0), heard(2, 0)];

    expect(chooseGateway(receptions, null)).toBe(2);
  });

  it('keeps the gateway that served the collar last while it is about as good', () => {
    const receptions = [heard(1, 0), heard(2, 1)];

    expect(chooseGateway(receptions, 1)).toBe(1);
    expect(chooseGateway(receptions, null)).toBe(2);
  });

  it('moves to another gateway when it is clearly better', () => {
    const receptions = [heard(1, -10), heard(2, 0)];

    expect(chooseGateway(receptions, 1)).toBe(2);
  });

  it('ignores the last gateway when it no longer hears the collar', () => {
    expect(chooseGateway([heard(2, -10)], 1)).toBe(2);
  });

  it('counts a reception without signal values as the weakest', () => {
    expect(chooseGateway([heard(1, null), heard(2, -17)], null)).toBe(1);
    expect(chooseGateway([heard(1, null), heard(2, -10)], null)).toBe(2);
  });
});
