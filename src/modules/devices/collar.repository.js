import {
  eq, and, or,
  isNull, inArray, sql,
} from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import collars from './collar.schema';
import { DEFAULT_BOARD_VERSION } from './board.constants';
import buildConditions from '../../shared/utils/buildConditions';
import escapeLike from '../../shared/utils/escapeLike';
import unaccentIlike from '../../shared/utils/unaccentIlike';

const collarRepository = {
  async findAll(options = {}, tx = db) {
    const conditions = buildConditions(collars, options.where);

    const query = tx
      .select()
      .from(collars)
      .where(
        and(
          ...conditions,
          isNull(collars.deletedAt),
        ),
      );

    const collarList = await query;

    return collarList;
  },

  async findById(id, tx = db) {
    const result = await tx
      .select()
      .from(collars)
      .where(and(
        eq(collars.id, id),
        isNull(collars.deletedAt),
      ));

    return result[0] ?? null;
  },

  // Deleted included: historic positions keep their collar
  async findByIdWithDeleted(id, tx = db) {
    const [result] = await tx
      .select()
      .from(collars)
      .where(eq(collars.id, id));

    return result ?? null;
  },

  async findByIds(ids, tx = db) {
    if (ids.length === 0) {
      return [];
    }

    return tx
      .select()
      .from(collars)
      .where(and(
        inArray(collars.id, ids),
        isNull(collars.deletedAt),
      ));
  },

  // Collars (not deleted) with these codes
  async findByCodes(codes, tx = db) {
    if (codes.length === 0) {
      return [];
    }

    return tx.select()
      .from(collars)
      .where(and(inArray(collars.code, codes), isNull(collars.deletedAt)));
  },

  async findByCode(code, tx = db) {
    const [result] = await tx
      .select()
      .from(collars)
      .where(and(
        eq(collars.code, code),
        isNull(collars.deletedAt),
      ));

    return result ?? null;
  },

  async findByMac(mac, tx = db) {
    const [result] = await tx
      .select()
      .from(collars)
      .where(and(
        eq(collars.mac, mac),
        isNull(collars.deletedAt),
      ));

    return result ?? null;
  },

  async findByMacs(macs, tx = db) {
    if (macs.length === 0) {
      return [];
    }

    return tx
      .select()
      .from(collars)
      .where(and(
        inArray(collars.mac, macs),
        isNull(collars.deletedAt),
      ));
  },

  // Codes of every collar, deleted included
  // Codes and macs are chosen and checked by reading the collars, then inserting: one collar at a
  // time (until the transaction ends), so two creations at once don't take the same code
  async lockCodes(tx) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('collars.code'))`);
  },

  async findAllCodes(tx = db) {
    return tx
      .select({
        code: collars.code,
        deletedAt: collars.deletedAt,
      })
      .from(collars);
  },

  async create(collar, tx = db) {
    const [created] = await tx
      .insert(collars)
      .values(collar)
      .returning();

    return created;
  },

  async update(id, values, tx = db) {
    const [updated] = await tx
      .update(collars)
      .set(values)
      .where(eq(collars.id, id))
      .returning();

    return updated ?? null;
  },

  // Version of a firmware code in the collars of the board that reported it (they boot with the
  // code only). A collar without a board reported runs the prototype one.
  async setFirmwareVersion(firmwareCode, boardVersion, version, tx = db) {
    const updated = await tx
      .update(collars)
      .set({ firmwareVersion: version, updatedAt: new Date() })
      .where(and(
        eq(collars.firmwareCode, firmwareCode),
        sql`coalesce(${collars.boardVersion}, ${DEFAULT_BOARD_VERSION}) = ${boardVersion}`,
        isNull(collars.deletedAt),
      ))
      .returning({ id: collars.id });

    return updated.length;
  },

  async delete(id, tx = db) {
    const now = new Date();
    const [deleted] = await tx
      .update(collars)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      // Once: deleting it again would change when it was deleted
      .where(and(eq(collars.id, id), isNull(collars.deletedAt)))
      .returning();

    return deleted ?? null;
  },

  async search(query, tx = db) {
    const escapedQuery = escapeLike(query);
    const pattern = `%${escapedQuery}%`;

    const conditions = [
      unaccentIlike(collars.description, pattern),
    ];

    const id = Number(query);

    if (Number.isInteger(id) && id > 0) {
      conditions.push(eq(collars.id, id));

      if (id <= 255) {
        conditions.push(eq(collars.code, id));
      }
    }

    return tx
      .select()
      .from(collars)
      .where(and(
        or(...conditions),
        isNull(collars.deletedAt),
      ))
      .limit(20);
  },
};

export default collarRepository;
