import { z } from 'zod';

import { dateRangeQuery } from '../../shared/validation/common';
import { INTEGRITY } from './rf.constants';

// Message sent by the gateway (POST /api/rf). Fields specific to each message type
// (ackCmd, gpsChars, mac, otaTarget, ...) are accepted as extra keys and stored in `data`.
const fields = {
  // 0 when the collar has no code yet (join) or the frame couldn't be decoded
  collarId: z.number().int().nonnegative().max(255),

  // Missing (or null) in messages without a position: boot, diag, a position without fix...
  latitude: z.number()
    .finite()
    .min(-90)
    .max(90)
    .nullish(),

  longitude: z.number()
    .finite()
    .min(-180)
    .max(180)
    .nullish(),

  // Without NTP the gateway doesn't send it: use the reception time
  recordedAt: z.iso.datetime()
    .transform((value) => new Date(value))
    .default(() => new Date()),

  // Missing in gateways before message types (position only)
  type: z.string().max(16).nullish(),
  integrity: z.string().max(16).nullish(),
  raw: z.string().regex(/^[0-9a-fA-F]*$/).max(128).nullish(),
  seq: z.number().int().nonnegative().max(32767)
    .nullish(),

  // null when the collar or the gateway has no value for it
  speed: z.number().finite().nullish(),
  altitude: z.number().finite().nullish(),
  satellitesCount: z.number().int().nonnegative().nullish(),

  hdop: z.number().finite().nonnegative().nullish(),
  // Estimated error of the fix in meters (firmware >= 6), or its 6-bit code when the gateway didn't
  // know the firmware of the collar (positionAccuracy). Stored in `data`.
  accuracy: z.number().finite().nonnegative().nullish(),
  qualityCode: z.number().int().min(0).max(63)
    .nullish(),
  rssi: z.number().finite().nullish(),
  snr: z.number().finite().nullish(),
  voltage: z.number().finite().nullish(),

  crc: z.string().nullish(),

  // A frame forwarded by a repeater (missing if the gateway heard the collar directly): how the
  // repeater heard the collar, and the delay of the forward (recordedAt already discounts it). The
  // rssi, snr and freqErr above are then how the gateway heard the repeater.
  relay: z.object({
    id: z.number().int().min(1).max(255),
    rssi: z.number().finite().nullish(),
    snr: z.number().finite().nullish(),
    freqErr: z.number().finite().nullish(),
    delayMs: z.number().int().nonnegative().nullish(),
  }).nullish(),

  // A frame the collar transmitted again on a resend command: how old it was (recordedAt is
  // already the original time)
  retransmit: z.object({ ageS: z.number().int().nonnegative() }).nullish(),

  // Of the gateway, not of the message: free frames in its command queue (gateways before it don't
  // send it)
  queueFree: z.number().int().min(0).max(255)
    .nullish(),
};

const intactMessage = z.looseObject(fields);

// A frame the gateway marked as damaged (its CRC failed) decodes into any value: one out of range
// doesn't reject the message. The invalid fields are dropped, and the message is stored as a
// corrupted frame (kept for the signal: rssi, snr...). Without a valid collar, the collar is 0.
const damagedMessage = z.looseObject({
  ...Object.fromEntries(Object.entries(fields).map(([name, schema]) => [
    name,
    schema.catch(undefined),
  ])),
  collarId: fields.collarId.catch(0),
  recordedAt: fields.recordedAt.catch(() => new Date()),
  integrity: z.literal(INTEGRITY.BAD),
});

// An intact frame must be valid: a field out of range is a bug of the gateway (400, naming the
// field)
const rawRfMessageValidator = z.unknown().transform((body, ctx) => {
  const intact = intactMessage.safeParse(body);

  if (intact.success) {
    return intact.data;
  }

  if (body?.integrity === INTEGRITY.BAD) {
    return damagedMessage.parse(body);
  }

  intact.error.issues.forEach((issue) => ctx.addIssue({
    code: 'custom', path: issue.path, message: issue.message,
  }));

  return z.NEVER;
});

export default rawRfMessageValidator;

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

// GET /api/rf. Default: the last 3 hours, the newest first (?order=asc: in the order they happened)
export const rawRfMessageListQuery = dateRangeQuery(() => new Date(Date.now() - THREE_HOURS_MS), {
  order: z.enum(['asc', 'desc']).default('desc'),
});
