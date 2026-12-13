import { describe, it, expect } from 'vitest';

import { findGaps } from './resend.util';

const now = Date.parse('2026-12-12T12:00:00Z');
// A frame `minutes` ago, received then
const frame = (seq: number, minutesAgo: number, extra: object = {}) => {
  const at = new Date(now - minutesAgo * 60_000).toISOString();
  return {
    seq, type: 'pos', recordedAt: at, createdAt: at, ...extra,
  };
};

describe('findGaps', () => {
  it('finds the sequence numbers missed between two frames', () => {
    expect(findGaps([frame(3, 20), frame(6, 10)], now)).toEqual([{
      seqs: [4, 5], after: frame(3, 20).recordedAt, before: frame(6, 10).recordedAt,
    }]);
  });

  it('goes around after 15', () => {
    expect(findGaps([frame(14, 20), frame(1, 10)], now)[0].seqs).toEqual([15, 0]);
  });

  it('takes the duplicates as one frame, whatever their order', () => {
    expect(findGaps([frame(6, 10), frame(3, 20), frame(3, 19.8), frame(4, 15), frame(5, 12)], now))
      .toEqual([]);
  });

  it('does not ask for more than 4 in a row, nor across more than an hour', () => {
    expect(findGaps([frame(3, 30), frame(9, 10)], now)).toEqual([]);
    expect(findGaps([frame(3, 59), frame(5, 1)], now)).toHaveLength(1);
    expect(findGaps([frame(3, 61), frame(5, 30)], now)).toEqual([]);
    expect(findGaps([frame(3, 140), frame(5, 70)], now)).toEqual([]);
  });

  it('waits a minute for the other gateways', () => {
    expect(findGaps([frame(3, 5), frame(5, 0.5)], now)).toEqual([]);
    expect(findGaps([frame(3, 5), frame(5, 1)], now)).toHaveLength(1);
  });

  it('does not ask for what a collar had before it booted', () => {
    expect(findGaps([frame(9, 20), frame(0, 10, { type: 'boot' })], now)).toEqual([]);
  });
});
