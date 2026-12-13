// Frames of a collar the server missed (firmware 6 keeps the last frame of each sequence number,
// 0..15, and transmits it again on a resend command). What arrived through every gateway, the
// repeater or a resend counts: a gateway alone can't know whether another one got it.

export const SEQ_MODULO = 16;
// More missed in a row: can't tell which (and the collar sends at most 4 per resend)
export const MAX_MISSING = 4;
// The frame before the gap must be this recent (the collar keeps them 3 h, and further apart the
// count may have gone around)
export const MAX_GAP_MS = 60 * 60 * 1000;
// Another gateway may still post the missing frames: the gap is asked for after this
export const SETTLE_MS = 60 * 1000;
// Receptions of the same transmission (duplicates) are this close
const SAME_TRANSMISSION_MS = 30 * 1000;

// messages: intact receptions of one collar ({ seq, type, recordedAt, createdAt }), any order.
// Gaps to ask for at `now`: [{ seqs, after, before }] (after, before: recordedAt of the frames
// around it, ISO). Not after a boot (the collar starts its memory again: it doesn't have them).
export function findGaps(messages, now) {
  const sorted = [...messages]
    .sort((a, b) => new Date(a.recordedAt) - new Date(b.recordedAt));

  // One per transmission
  const frames = sorted.filter((m, i) => {
    const prev = sorted[i - 1];
    return !prev || prev.seq !== m.seq
      || new Date(m.recordedAt) - new Date(prev.recordedAt) > SAME_TRANSMISSION_MS;
  });

  const gaps = [];
  for (let i = 1; i < frames.length; i += 1) {
    const p = frames[i - 1];
    const s = frames[i];
    const missing = (s.seq - p.seq - 1 + SEQ_MODULO) % SEQ_MODULO;
    const pAt = new Date(p.recordedAt).getTime();

    if (missing >= 1 && missing <= MAX_MISSING
      && s.type !== 'boot'
      && new Date(s.recordedAt).getTime() - pAt <= MAX_GAP_MS
      && now - pAt <= MAX_GAP_MS
      && now - new Date(s.createdAt).getTime() >= SETTLE_MS) {
      gaps.push({
        seqs: Array.from({ length: missing }, (_, k) => (p.seq + 1 + k) % SEQ_MODULO),
        after: new Date(p.recordedAt).toISOString(),
        before: new Date(s.recordedAt).toISOString(),
      });
    }
  }

  return gaps;
}
