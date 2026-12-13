import {
  eq, ne, and, or, lt, gte, inArray, notInArray,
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
import { SAME_TRANSMISSION_MS } from './commandRouting';
import { GATEWAY_32_COMMANDS } from '../telemetry/rf.constants';

const targetWithCommand = {
  ...getTableColumns(commandTargets),
  type: commands.type,
  payload: commands.payload,
};

// The gateway that has the target missed a transmission of the collar that another gateway heard
// after it was handed (only settled receptions: the duplicates of that transmission are in): it
// can't deliver it, another one may. A collar that sleeps, heard by nobody, stays where it is.
// Only direct receptions count, on both sides: a gateway that heard a repeater didn't hear the
// collar, and can't answer it through the repeater.
const holderMissed = (settledBefore) => sql`(
  ${commandTargets.status} = 'delivered' AND EXISTS (
    SELECT 1 FROM ${rawRfMessages} r
    WHERE r.collar_code = (SELECT c.code FROM ${collars} c WHERE c.id = ${commandTargets.collarId})
      AND r.relay_id IS NULL
      AND r.gateway_id <> ${commandTargets.gatewayId}
      AND r.recorded_at > ${commandTargets.deliveredAt}
      AND r.created_at < ${settledBefore}
      AND NOT EXISTS (
        SELECT 1 FROM ${rawRfMessages} h
        WHERE h.collar_code = r.collar_code
          AND h.gateway_id = ${commandTargets.gatewayId}
          AND h.relay_id IS NULL
          AND h.recorded_at >= r.recorded_at - ${`${SAME_TRANSMISSION_MS} milliseconds`}::interval
      )
  )
)`;

// Targets to hand to a gateway: never delivered; delivered before `redeliverBefore` without a
// result (the gateway may have lost its queue); or delivered to a gateway that missed the collar
const deliverable = ({ redeliverBefore, settledBefore }) => or(
  eq(commandTargets.status, 'pending'),
  and(
    eq(commandTargets.status, 'delivered'),
    lt(commandTargets.deliveredAt, redeliverBefore),
  ),
  holderMissed(settledBefore),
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
  // same collar don't take the same targets. assignCode: also one handed before `settledBefore`,
  // since the collar joins again until it gets its code (through this gateway or another one)
  async findDeliverable(collarId, options, tx = db) {
    const { limit, type, settledBefore } = options;

    return tx
      .select(targetWithCommand)
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        isNull(commands.canceledAt),
        type ? eq(commands.type, type) : undefined,
        type === 'assignCode'
          ? or(
            deliverable(options),
            and(eq(commandTargets.status, 'delivered'), lt(commandTargets.deliveredAt, settledBefore)),
          )
          : deliverable(options),
      ))
      .orderBy(asc(commandTargets.id))
      .limit(limit)
      .for('update', { of: commandTargets, skipLocked: true });
  },

  // Targets a gateway may get in a poll, before choosing the gateway of each collar: of collars it
  // heard directly since `heardSince` (a reception already settled, see findReceptions; not through
  // a repeater: it can't answer the collar that way). An OTA only for a
  // gateway that supports it. assignCode is not here: it goes in the response to the join.
  // holderMissed: the gateway that has it missed the collar (it goes to another one).
  async findPollable(gateway, options, tx = db) {
    const { heardSince, settledBefore } = options;

    return tx
      .select({
        ...targetWithCommand,
        collarCode: collars.code,
        holderMissed: holderMissed(settledBefore).mapWith(Boolean),
      })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .innerJoin(collars, eq(collars.id, commandTargets.collarId))
      .where(and(
        isNull(commands.canceledAt),
        isNull(collars.deletedAt),
        ne(commands.type, 'assignCode'),
        gateway.supportsOta ? undefined : notInArray(commands.type, GATEWAY_32_COMMANDS),
        deliverable(options),
        sql`EXISTS (
          SELECT 1 FROM ${rawRfMessages} r
          WHERE r.collar_code = ${collars.code} AND r.gateway_id = ${gateway.id}
            AND r.relay_id IS NULL AND r.recorded_at >= ${heardSince} AND r.created_at < ${settledBefore}
        )`,
      ))
      .orderBy(asc(commandTargets.id));
  },

  // Direct receptions of the collars since `since` (duplicates too), with the signal of each
  // gateway. Only those arrived before `settledBefore`: every gateway that heard them has posted
  // them. Not those through a repeater: the signal is of the repeater, and the gateway can't answer
  // the collar that way.
  async findReceptions(collarCodes, { since, settledBefore }, tx = db) {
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
      })
      .from(rawRfMessages)
      .innerJoin(gateways, eq(gateways.id, rawRfMessages.gatewayId))
      .where(and(
        inArray(rawRfMessages.collarCode, collarCodes),
        isNull(rawRfMessages.relayId),
        gte(rawRfMessages.recordedAt, since),
        lt(rawRfMessages.createdAt, settledBefore),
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
        gateway.supportsOta ? undefined : notInArray(commands.type, GATEWAY_32_COMMANDS),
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

  // Payloads of the commands of this type for the collars since `since`: { collarId, payload }
  async findRecentPayloads(collarIds, type, since, tx = db) {
    if (collarIds.length === 0) {
      return [];
    }

    return tx
      .select({ collarId: commandTargets.collarId, payload: commands.payload })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        inArray(commandTargets.collarId, collarIds),
        eq(commands.type, type),
        gte(commands.createdAt, since),
      ));
  },

  // The latest target of this type for the collar, whatever its state (null if none)
  async findLastTarget(collarId, type, tx = db) {
    const [result] = await tx
      .select({
        ...targetWithCommand,
        createdAt: commands.createdAt,
        canceledAt: commands.canceledAt,
      })
      .from(commandTargets)
      .innerJoin(commands, eq(commands.id, commandTargets.commandId))
      .where(and(
        eq(commandTargets.collarId, collarId),
        eq(commands.type, type),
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
