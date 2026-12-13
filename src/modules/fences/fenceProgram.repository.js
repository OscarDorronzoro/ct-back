import {
  eq, and, desc, inArray, isNull, sql, getTableColumns,
} from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import { fencePrograms, fenceProgramVersions } from './fenceProgram.schema';
import zones from '../monitoring/zone.schema';
import groups from '../livestock/group.schema';

const { file: _file, ...versionColumns } = getTableColumns(fenceProgramVersions);

// The current assignments and memberships. clock_timestamp, not now(): the services date them with
// the time of the request, after the transaction started.
const current = (table) => sql`(${table}.date_from <= clock_timestamp()
  AND (${table}.date_to IS NULL OR ${table}.date_to > clock_timestamp()))`;

const fenceProgramRepository = {

  async findDraft(groupId, tx = db) {
    const [row] = await tx.select().from(fencePrograms).where(eq(fencePrograms.groupId, groupId));
    return row ?? null;
  },

  async saveDraft(groupId, draft, userId, tx = db) {
    const values = {
      groupId, draft, updatedAt: new Date(), updatedBy: userId,
    };
    const [row] = await tx.insert(fencePrograms)
      .values(values)
      .onConflictDoUpdate({ target: fencePrograms.groupId, set: values })
      .returning();
    return row;
  },

  // The draft and its versions
  async delete(groupId, tx = db) {
    await tx.delete(fenceProgramVersions).where(eq(fenceProgramVersions.groupId, groupId));
    const [row] = await tx.delete(fencePrograms)
      .where(eq(fencePrograms.groupId, groupId))
      .returning();
    return row ?? null;
  },

  // Without the files, the newest first
  async findVersions(groupId, tx = db) {
    return tx.select(versionColumns)
      .from(fenceProgramVersions)
      .where(eq(fenceProgramVersions.groupId, groupId))
      .orderBy(desc(fenceProgramVersions.version));
  },

  async findVersion(groupId, version, tx = db) {
    const [row] = await tx.select()
      .from(fenceProgramVersions)
      .where(and(
        eq(fenceProgramVersions.groupId, groupId),
        eq(fenceProgramVersions.version, version),
      ));
    return row ?? null;
  },

  async createVersion(version, tx = db) {
    const [row] = await tx.insert(fenceProgramVersions).values(version).returning(versionColumns);
    return row;
  },

  // Zones of the program: points ([lat, lon], without repeating the first) and whether the polygon
  // is valid (its sides don't cross)
  async findZones(zoneIds, tx = db) {
    if (zoneIds.length === 0) {
      return [];
    }

    return tx.select({
      id: zones.id,
      name: zones.name,
      points: zones.points,
      valid: sql`ST_IsValid(${zones.points}::geometry)`.mapWith(Boolean),
    })
      .from(zones)
      .where(and(inArray(zones.id, zoneIds), isNull(zones.deletedAt)));
  },

  // Whether the union of the zones `a` touches or overlaps the union of `b`, within `toleranceM`
  // (the file rounds the vertices to 1e-5 °, about 1 m)
  async zonesTouch(a, b, toleranceM, tx = db) {
    const union = (ids) => sql`(SELECT ST_Union(z.polygon::geometry) FROM zones z
      WHERE z.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}))`;

    const result = await tx.execute(sql`SELECT ST_DWithin(
      ${union(a)}::geography, ${union(b)}::geography, ${toleranceM}) AS touch`);

    return Boolean(result.rows[0]?.touch);
  },

  // Collars on the cows of the group now: { collarId, code, cowId, alias }
  async findCollarsOfGroup(groupId, tx = db) {
    const result = await tx.execute(sql`
      SELECT c.id AS "collarId", c.code, cow.id AS "cowId", cow.alias
      FROM cow_group_memberships m
      JOIN cows cow ON cow.id = m.cow_id AND cow.deleted_at IS NULL
      JOIN cow_collar_assignments a ON a.cow_id = m.cow_id AND ${current(sql`a`)}
      JOIN collars c ON c.id = a.collar_id AND c.deleted_at IS NULL
      WHERE m.group_id = ${groupId} AND ${current(sql`m`)}
      ORDER BY c.code`);
    return result.rows;
  },

  // Cows of the group that are also, now, in another group with a published program
  async findCowsInOtherPrograms(groupId, tx = db) {
    const result = await tx.execute(sql`
      SELECT DISTINCT cow.id AS "cowId", cow.alias, g.id AS "groupId", g.name AS "groupName"
      FROM cow_group_memberships m
      JOIN cows cow ON cow.id = m.cow_id AND cow.deleted_at IS NULL
      JOIN cow_group_memberships o ON o.cow_id = m.cow_id AND o.group_id <> m.group_id
        AND ${current(sql`o`)}
      JOIN ${groups} g ON g.id = o.group_id
      WHERE m.group_id = ${groupId} AND ${current(sql`m`)}
        AND EXISTS (SELECT 1 FROM fence_program_versions v WHERE v.group_id = o.group_id)
      ORDER BY cow.alias`);
    return result.rows;
  },

  // Cows among these in a group with a published program now
  async findCowsWithProgram(cowIds, tx = db) {
    if (cowIds.length === 0) {
      return [];
    }

    const result = await tx.execute(sql`
      SELECT DISTINCT m.cow_id AS "cowId" FROM cow_group_memberships m
      WHERE m.cow_id IN (${sql.join(cowIds.map((id) => sql`${id}`), sql`, `)})
        AND ${current(sql`m`)}
        AND EXISTS (SELECT 1 FROM fence_program_versions v WHERE v.group_id = m.group_id)`);
    return result.rows.map((r) => r.cowId);
  },

  // Groups with a published program among these
  async findGroupsWithProgram(groupIds, tx = db) {
    if (groupIds.length === 0) {
      return [];
    }

    const rows = await tx.selectDistinct({ groupId: fenceProgramVersions.groupId })
      .from(fenceProgramVersions)
      .where(inArray(fenceProgramVersions.groupId, groupIds));
    return rows.map((r) => r.groupId);
  },

  // The program each collar must have now: the latest version of the group with a program of the
  // cow it is on (null fields if none). { collarId, groupId, version, size, sha256 }
  async findDesired(collarIds, tx = db) {
    if (collarIds.length === 0) {
      return [];
    }

    const result = await tx.execute(sql`
      SELECT c.id AS "collarId", v.group_id AS "groupId", v.version, v.size, v.sha256
      FROM collars c
      LEFT JOIN cow_collar_assignments a ON a.collar_id = c.id AND ${current(sql`a`)}
      LEFT JOIN LATERAL (
        SELECT v.group_id, v.version, v.size, v.sha256
        FROM cow_group_memberships m
        JOIN fence_program_versions v ON v.group_id = m.group_id
        WHERE m.cow_id = a.cow_id AND ${current(sql`m`)}
        ORDER BY v.version DESC
        LIMIT 1
      ) v ON true
      WHERE c.id IN (${sql.join(collarIds.map((id) => sql`${id}`), sql`, `)})
        AND c.deleted_at IS NULL`);
    return result.rows;
  },

  // Collars of these cows now (to sync their program after the cows change)
  async findCollarIdsOfCows(cowIds, tx = db) {
    if (cowIds.length === 0) {
      return [];
    }

    const result = await tx.execute(sql`
      SELECT DISTINCT a.collar_id AS "collarId" FROM cow_collar_assignments a
      WHERE a.cow_id IN (${sql.join(cowIds.map((id) => sql`${id}`), sql`, `)})
        AND ${current(sql`a`)}`);
    return result.rows.map((r) => r.collarId);
  },

  // Collars on the cows of the group now (ids only)
  async findCollarIdsOfGroup(groupId, tx = db) {
    const rows = await fenceProgramRepository.findCollarsOfGroup(groupId, tx);
    return rows.map((r) => r.collarId);
  },

  // Latest program state each collar reported (event programStatus): metadata and when
  async findLastStatuses(collarIds, eventTypeId, tx = db) {
    if (collarIds.length === 0) {
      return new Map();
    }

    const result = await tx.execute(sql`
      SELECT DISTINCT ON (e.collar_id) e.collar_id AS "collarId", e.metadata, e.occurred_at AS "occurredAt"
      FROM events e
      WHERE e.event_type_id = ${eventTypeId}
        AND e.collar_id IN (${sql.join(collarIds.map((id) => sql`${id}`), sql`, `)})
      ORDER BY e.collar_id, e.occurred_at DESC, e.id DESC`);
    return new Map(result.rows.map((r) => [r.collarId, r]));
  },

};

export default fenceProgramRepository;
