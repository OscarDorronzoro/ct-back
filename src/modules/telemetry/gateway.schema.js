import {
  pgTable,
  integer,
  smallint,
  boolean,
  varchar,
  timestamp,
} from 'drizzle-orm/pg-core';

const gateways = pgTable('gateways', {
  id: integer().notNull().primaryKey().generatedAlwaysAsIdentity(),
  description: varchar(),
  apiKeyHash: varchar('api_key_hash').notNull().unique(),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  // Serves firmware updates (OTA) to the collars
  supportsOta: boolean('supports_ota').notNull().default(false),
  // Free frames in its command queue, as last reported
  queueFree: smallint('queue_free'),
  queueFreeAt: timestamp('queue_free_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export default gateways;
