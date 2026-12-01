import { z } from 'zod';

import { dateRangeQuery } from '../../shared/validation/common';

// Message sent by the gateway (POST /api/rf). Fields specific to each message type
// (ackCmd, gpsChars, mac, otaTarget, ...) are accepted as extra keys and stored in `data`.
const rawRfMessageValidator = z.looseObject({
  // 0 when the collar has no code yet (join) or the frame couldn't be decoded
  collarId: z.number().int().nonnegative(),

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
  rssi: z.number().finite().nullish(),
  snr: z.number().finite().nullish(),
  voltage: z.number().finite().nullish(),

  crc: z.string().nullish(),
});

export default rawRfMessageValidator;

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

// GET /api/rf. Default: the last 3 hours
export const rawRfMessageListQuery = dateRangeQuery(() => new Date(Date.now() - THREE_HOURS_MS));
