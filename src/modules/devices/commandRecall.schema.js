import {
  pgTable, bigint, integer, timestamp,
} from 'drizzle-orm/pg-core';

// A command target moved to another gateway: the gateway here must drop it from its queue
const commandRecalls = pgTable('command_recalls', {
  commandTargetId: bigint('command_target_id', { mode: 'number' }).notNull(),
  gatewayId: integer('gateway_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export default commandRecalls;
