import {
  pgTable, integer, smallint, varchar, char, text, timestamp,
} from 'drizzle-orm/pg-core';

const firmwares = pgTable('firmwares', {
  id: integer().notNull().primaryKey().generatedAlwaysAsIdentity(),
  code: smallint().notNull(),
  version: varchar({ length: 20 }).notNull(),
  // Board it is built for (board.constants)
  boardVersion: smallint('board_version').notNull(),
  // The binary is optional (a firmware can be only documented): all of these, or none
  filename: varchar(),
  size: integer(),
  md5: char({ length: 32 }),
  sha256: char({ length: 64 }),
  notes: text(),
  createdBy: integer('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
});

export default firmwares;
