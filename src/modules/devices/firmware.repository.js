import {
  eq, ne, and, or, isNull, isNotNull, asc, desc, exists, sql,
} from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import firmwares from './firmware.schema';
import commands from './command.schema';
import commandTargets from './commandTarget.schema';

const firmwareRepository = {

  async findAll(tx = db) {
    return tx
      .select()
      .from(firmwares)
      .where(isNull(firmwares.deletedAt))
      .orderBy(asc(firmwares.boardVersion), desc(firmwares.code));
  },

  async findById(id, tx = db) {
    const [result] = await tx
      .select()
      .from(firmwares)
      .where(and(
        eq(firmwares.id, id),
        isNull(firmwares.deletedAt),
      ));

    return result ?? null;
  },

  // Deleted included: collars may report or still be downloading a deleted firmware
  async findByCode(code, boardVersion, tx = db) {
    const [result] = await tx
      .select()
      .from(firmwares)
      .where(and(eq(firmwares.code, code), eq(firmwares.boardVersion, boardVersion)));

    return result ?? null;
  },

  async findByVersion(version, boardVersion, tx = db) {
    const [result] = await tx
      .select()
      .from(firmwares)
      .where(and(
        eq(firmwares.version, version),
        eq(firmwares.boardVersion, boardVersion),
        isNull(firmwares.deletedAt),
      ));

    return result ?? null;
  },

  // The latest firmware of the board that can be installed (with its binary)
  async findLatest(boardVersion, tx = db) {
    const [result] = await tx
      .select()
      .from(firmwares)
      .where(and(
        eq(firmwares.boardVersion, boardVersion),
        isNotNull(firmwares.filename),
        isNull(firmwares.deletedAt),
      ))
      .orderBy(desc(firmwares.code))
      .limit(1);

    return result ?? null;
  },

  async create(firmware, tx = db) {
    const [created] = await tx
      .insert(firmwares)
      .values(firmware)
      .returning();

    return created;
  },

  // OTA commands not finished that install this firmware. The payload has one firmware per board
  // (firmwares[]); commands before boards have a single firmwareId.
  openOtaUsing(firmwareId, tx = db) {
    return tx
      .select({ id: commandTargets.id })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commands.type, 'ota'),
        sql`(
          (${commands.payload}->>'firmwareId')::int = ${firmwareId}
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(coalesce(${commands.payload}->'firmwares', '[]')) f
            WHERE (f->>'firmwareId')::int = ${firmwareId}
          )
        )`,
        ne(commandTargets.status, 'done'),
      ));
  },

  async isInOpenOta(firmwareId, tx = db) {
    const [row] = await this.openOtaUsing(firmwareId, tx).limit(1);

    return Boolean(row);
  },

  // Binaries that must be kept: firmwares not deleted, and deleted ones that an unfinished OTA
  // command still points to (the gateway may be downloading it)
  async findFilenamesInUse(tx = db) {
    const rows = await tx
      .select({ filename: firmwares.filename })
      .from(firmwares)
      .where(and(
        isNotNull(firmwares.filename),
        or(
          isNull(firmwares.deletedAt),
          exists(this.openOtaUsing(firmwares.id, tx)),
        ),
      ));

    return new Set(rows.map((row) => row.filename));
  },

  // binary: { filename, size, md5, sha256 }, or all null to remove it
  async setBinary(id, binary, tx = db) {
    const [updated] = await tx
      .update(firmwares)
      .set(binary)
      .where(and(eq(firmwares.id, id), isNull(firmwares.deletedAt)))
      .returning();

    return updated ?? null;
  },

  async delete(id, tx = db) {
    const [deleted] = await tx
      .update(firmwares)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(firmwares.id, id),
        isNull(firmwares.deletedAt),
      ))
      .returning();

    return deleted ?? null;
  },

};

export default firmwareRepository;
