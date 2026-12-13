import {
  pgTable, integer, jsonb, timestamp, customType, char,
} from 'drizzle-orm/pg-core';

const bytea = customType({
  dataType() {
    return 'bytea';
  },
});

// Draft of the fence program of a group of cows (fenceProgram.validator: draftSchema)
export const fencePrograms = pgTable('fence_programs', {
  groupId: integer('group_id').primaryKey(),
  draft: jsonb().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  updatedBy: integer('updated_by'),
});

// Published versions: the file of the collars, immutable
export const fenceProgramVersions = pgTable('fence_program_versions', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  groupId: integer('group_id').notNull(),
  version: integer().notNull(),
  definition: jsonb().notNull(),
  file: bytea().notNull(),
  size: integer().notNull(),
  sha256: char({ length: 64 }).notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  publishedBy: integer('published_by'),
});
