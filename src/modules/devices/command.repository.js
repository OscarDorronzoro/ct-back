import {
  eq, ne, and, or, lt, gte, inArray,
  isNull, isNotNull,
  asc, desc, sql,
  getTableColumns,
} from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import commands from './command.schema';
import commandTargets from './commandTarget.schema';
import collars from './collar.schema';
import rawRfMessages from '../telemetry/rawRfMessage.schema';
import gateways from '../telemetry/gateway.schema';
import commandRecalls from './commandRecall.schema';

const targetWithCommand = {
  ...getTableColumns(commandTargets),
  type: commands.type,
  payload: commands.payload,
};

// Targets to hand to a gateway: never delivered; delivered before `redeliverBefore` without a
// result (the gateway may have lost its queue); or delivered before `reassignBefore` to a gateway
// that hasn't heard the collar since then (it can't deliver it: another one may)
const deliverable = ({ redeliverBefore, reassignBefore }) => or(
  eq(commandTargets.status, 'pending'),
  and(
    eq(commandTargets.status, 'delivered'),
    lt(commandTargets.deliveredAt, redeliverBefore),
  ),
  and(
    eq(commandTargets.status, 'delivered'),
    lt(commandTargets.deliveredAt, reassignBefore),
    sql`NOT EXISTS (
      SELECT 1 FROM ${rawRfMessages} r
      WHERE r.collar_code = (SELECT c.code FROM ${collars} c WHERE c.id = ${commandTargets.collarId})
        AND r.gateway_id = ${commandTargets.gatewayId}
        AND r.recorded_at >= ${reassignBefore}
    )`,
  ),
);

const commandRepository = {

  async create(command, tx = db) {
    const [created] = await tx
      .insert(commands)
      .values(command)
      .returning();

    return created;
  },

  async createTargets(targets, tx = db) {
    if (targets.length === 0) {
      return [];
    }

    return tx
      .insert(commandTargets)
      .values(targets)
      .returning();
  },

  async findById(id, tx = db) {
    const [result] = await tx
      .select()
      .from(commands)
      .where(eq(commands.id, id));

    return result ?? null;
  },

  // Commands with a summary of their targets. Filtered by collar, the summary is for that collar.
  async findAll(options = {}, tx = db) {
    const conditions = [];

    if (options.collarId) {
      conditions.push(eq(commandTargets.collarId, options.collarId));
    }

    let query = tx
      .select({
        ...getTableColumns(commands),
        targets: sql`count(${commandTargets.id})::int`,
        pending: sql`count(*) filter (where ${commandTargets.status} = 'pending')::int`,
        delivered: sql`count(*) filter (where ${commandTargets.status} = 'delivered')::int`,
        succeeded: sql`count(*) filter (where ${commandTargets.result} in ('ok', 'duplicate'))::int`,
        failed: sql`count(*) filter (where ${commandTargets.result} in ('badParams', 'unsupported', 'noAnswer'))::int`,
        canceled: sql`count(*) filter (where ${commandTargets.result} = 'canceled')::int`,
      })
      .from(commands)
      .leftJoin(commandTargets, eq(commandTargets.commandId, commands.id));

    if (conditions.length > 0) {
      query = query.where(and(...conditions));
    }

    return query
      .groupBy(commands.id)
      .orderBy(desc(commands.id))
      .limit(options.limit ?? 100);
  },

  async findTargetsByCommand(commandId, tx = db) {
    return tx
      .select({
        ...getTableColumns(commandTargets),
        collarCode: collars.code,
      })
      .from(commandTargets)
      .innerJoin(collars, eq(collars.id, commandTargets.collarId))
      .where(eq(commandTargets.commandId, commandId))
      .orderBy(asc(commandTargets.id));
  },

  async findTargetsByIds(ids, tx = db) {
    if (ids.length === 0) {
      return [];
    }

    return tx
      .select(targetWithCommand)
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(inArray(commandTargets.id, ids));
  },

  // Targets of a collar to hand to a gateway (see deliverable), locked so two gateways hearing the
  // same collar don't take the same targets
  async findDeliverable(collarId, options, tx = db) {
    const { limit, type } = options;

    return tx
      .select(targetWithCommand)
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        isNull(commands.canceledAt),
        type ? eq(commands.type, type) : undefined,
        deliverable(options),
      ))
      .orderBy(asc(commandTargets.id))
      .limit(limit)
      .for('update', { of: commandTargets, skipLocked: true });
  },

  // Targets a gateway may get in a poll, before choosing the gateway of each collar: of collars it
  // heard since `heardSince`, whose latest reception arrived before `settledBefore` (the other
  // gateways that heard it have posted it by then). An OTA only for a gateway that supports it.
  // assignCode is not here: it goes in the response to the join.
  async findPollable(gateway, options, tx = db) {
    const { heardSince, settledBefore } = options;

    return tx
      .select({ ...targetWithCommand, collarCode: collars.code })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .innerJoin(collars, eq(collars.id, commandTargets.collarId))
      .where(and(
        isNull(commands.canceledAt),
        isNull(collars.deletedAt),
        ne(commands.type, 'assignCode'),
        gateway.supportsOta ? undefined : ne(commands.type, 'ota'),
        deliverable(options),
        sql`EXISTS (
          SELECT 1 FROM ${rawRfMessages} r
          WHERE r.collar_code = ${collars.code} AND r.gateway_id = ${gateway.id}
            AND r.recorded_at >= ${heardSince}
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM ${rawRfMessages} r
          WHERE r.collar_code = ${collars.code}
            AND r.recorded_at >= ${heardSince} AND r.created_at >= ${settledBefore}
        )`,
      ))
      .orderBy(asc(commandTargets.id));
  },

  // Receptions of the collars since `since` (duplicates too), with the signal of each gateway
  async findReceptions(collarCodes, since, tx = db) {
    if (collarCodes.length === 0) {
      return [];
    }

    return tx
      .select({
        collarCode: rawRfMessages.collarCode,
        gatewayId: rawRfMessages.gatewayId,
        supportsOta: gateways.supportsOta,
        rssi: rawRfMessages.rssi,
        snr: rawRfMessages.snr,
        recordedAt: rawRfMessages.recordedAt,
      })
      .from(rawRfMessages)
      .innerJoin(gateways, eq(gateways.id, rawRfMessages.gatewayId))
      .where(and(
        inArray(rawRfMessages.collarCode, collarCodes),
        gte(rawRfMessages.recordedAt, since),
      ));
  },

  // The gateway each collar got its latest command through
  async findLastGateways(collarIds, tx = db) {
    if (collarIds.length === 0) {
      return new Map();
    }

    const rows = await tx
      .selectDistinctOn([commandTargets.collarId], {
        collarId: commandTargets.collarId,
        gatewayId: commandTargets.gatewayId,
      })
      .from(commandTargets)
      .where(and(
        inArray(commandTargets.collarId, collarIds),
        isNotNull(commandTargets.gatewayId),
      ))
      .orderBy(commandTargets.collarId, desc(commandTargets.deliveredAt));

    return new Map(rows.map((row) => [row.collarId, row.gatewayId]));
  },

  // The targets, if still deliverable, locked so two polls don't hand the same ones
  async lockDeliverable(ids, options, tx = db) {
    if (ids.length === 0) {
      return [];
    }

    return tx
      .select(targetWithCommand)
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        inArray(commandTargets.id, ids),
        isNull(commands.canceledAt),
        deliverable(options),
      ))
      .orderBy(asc(commandTargets.id))
      .for('update', { of: commandTargets, skipLocked: true });
  },

  // Whether the collar has commands this gateway could get in a poll
  async hasPollable(collarId, gateway, options, tx = db) {
    const [row] = await tx
      .select({ id: commandTargets.id })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        isNull(commands.canceledAt),
        ne(commands.type, 'assignCode'),
        gateway.supportsOta ? undefined : ne(commands.type, 'ota'),
        deliverable(options),
      ))
      .limit(1);

    return Boolean(row);
  },

  // Handed to this gateway, but it dropped them (its queue was full): pending again, to be handed
  // in its next response instead of waiting for the redelivery
  async requeue(ids, gatewayId, tx = db) {
    if (ids.length === 0) {
      return [];
    }

    return tx
      .update(commandTargets)
      .set({ status: 'pending', gatewayId: null, deliveredAt: null })
      .where(and(
        inArray(commandTargets.id, ids),
        eq(commandTargets.status, 'delivered'),
        eq(commandTargets.gatewayId, gatewayId),
      ))
      .returning();
  },

  async markDelivered(ids, gatewayId, tx = db) {
    if (ids.length === 0) {
      return;
    }

    await tx
      .update(commandTargets)
      .set({
        status: 'delivered',
        gatewayId,
        deliveredAt: new Date(),
        deliveries: sql`${commandTargets.deliveries} + 1`,
      })
      .where(inArray(commandTargets.id, ids));
  },

  // Targets this gateway must drop from its queue: of canceled commands it has queued and hasn't
  // reported yet, and those moved to another gateway (recalls) it hasn't confirmed
  async findToCancel(gatewayId, tx = db) {
    const recalled = await tx
      .select({ id: commandRecalls.commandTargetId })
      .from(commandRecalls)
      .where(eq(commandRecalls.gatewayId, gatewayId));

    const canceled = await tx
      .select({ id: commandTargets.id })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.status, 'delivered'),
        eq(commandTargets.gatewayId, gatewayId),
        isNotNull(commands.canceledAt),
      ));

    return [...new Set([...canceled, ...recalled].map((row) => row.id))].sort((a, b) => a - b);
  },

  // The targets were moved from the gateway that had them: it must drop them
  async addRecalls(recalls, tx = db) {
    if (recalls.length === 0) {
      return;
    }

    await tx
      .insert(commandRecalls)
      .values(recalls)
      .onConflictDoNothing();
  },

  // The gateway dropped them (it reported them). Returns the ids it had to drop.
  async removeRecalls(ids, gatewayId, tx = db) {
    if (ids.length === 0) {
      return [];
    }

    const rows = await tx
      .delete(commandRecalls)
      .where(and(
        inArray(commandRecalls.commandTargetId, ids),
        eq(commandRecalls.gatewayId, gatewayId),
      ))
      .returning({ id: commandRecalls.commandTargetId });

    return rows.map((row) => row.id);
  },

  // Open target of a collar for a command type (to avoid duplicating system commands)
  // Most recent unfinished, not canceled target of a collar for a command type
  async findOpenTarget(collarId, type, tx = db) {
    const [result] = await tx
      .select(targetWithCommand)
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        eq(commands.type, type),
        isNull(commands.canceledAt),
        ne(commandTargets.status, 'done'),
      ))
      .orderBy(desc(commandTargets.id))
      .limit(1);

    return result ?? null;
  },

  // Targets finished with the same result. Those already done are left as they are, and with
  // gatewayId, those handed to another gateway. Returns the ones completed now.
  async completeTargets(ids, result, tx = db, { gatewayId } = {}) {
    if (ids.length === 0) {
      return [];
    }

    return tx
      .update(commandTargets)
      .set({
        status: 'done',
        result,
        completedAt: new Date(),
      })
      .where(and(
        inArray(commandTargets.id, ids),
        ne(commandTargets.status, 'done'),
        gatewayId ? eq(commandTargets.gatewayId, gatewayId) : undefined,
      ))
      .returning();
  },

  // Result of the installation reported by the collar: goes to its latest OTA handed to a gateway
  async setOtaResult(collarId, otaResult, at, tx = db) {
    const latest = tx
      .select({ id: commandTargets.id })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        eq(commands.type, 'ota'),
        isNotNull(commandTargets.deliveredAt),
      ))
      .orderBy(desc(commandTargets.deliveredAt))
      .limit(1);

    const [updated] = await tx
      .update(commandTargets)
      .set({ otaResult, otaResultAt: at })
      .where(eq(commandTargets.id, sql`(${latest})`))
      .returning();

    return updated ?? null;
  },

  // Targets not handed to a gateway yet are canceled here. Delivered ones are canceled
  // when the gateway reports them.
  async cancel(id, tx = db) {
    const now = new Date();

    const [canceled] = await tx
      .update(commands)
      .set({ canceledAt: now })
      .where(and(
        eq(commands.id, id),
        isNull(commands.canceledAt),
      ))
      .returning();

    if (!canceled) {
      return null;
    }

    await tx
      .update(commandTargets)
      .set({
        status: 'done',
        result: 'canceled',
        completedAt: now,
      })
      .where(and(
        eq(commandTargets.commandId, id),
        eq(commandTargets.status, 'pending'),
      ));

    return canceled;
  },

};

export default commandRepository;
