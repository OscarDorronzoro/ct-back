import {
  pgTable, bigint, integer, smallint, real, timestamp, varchar, jsonb,
} from 'drizzle-orm/pg-core';
import geographyPoint from '../../shared/db/types/geographyPoint';

const rawRfMessages = pgTable('raw_rf_messages', {
  id: bigint({ mode: 'number' }).notNull(),
  invalidReasonId: integer('invalid_reason_id'),
  collarCode: integer('collar_code'),
  type: varchar({ length: 16 }),
  integrity: varchar({ length: 16 }),
  raw: varchar({ length: 128 }),
  seq: smallint(),
  data: jsonb(),
  recordedAt: timestamp('recorded_at', { withTimezone: true, mode: 'date' }).notNull(),
  location: geographyPoint('location'),
  altitude: real(),
  speed: real(),
  satellitesCount: integer('satellites_count'),
  hdop: real(),
  voltage: real(),
  rssi: real(),
  snr: real(),
  crc: varchar(),
  gatewayId: integer('gateway_id'),
  // Forwarded by a repeater (null if the gateway heard the collar directly): how the repeater heard
  // the collar. rssi and snr are then how the gateway heard the repeater.
  relayId: smallint('relay_id'),
  relayRssi: real('relay_rssi'),
  relaySnr: real('relay_snr'),
  relayFreqErr: real('relay_freq_err'),
  relayDelayMs: integer('relay_delay_ms'),
  processedAt: timestamp('processed_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }),
});

export default rawRfMessages;
