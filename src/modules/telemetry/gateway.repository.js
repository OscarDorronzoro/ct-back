import {
  eq, and, isNull, asc,
} from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import gateways from './gateway.schema';

// What the API shows: never the hash of the key
const publicColumns = {
  id: gateways.id,
  description: gateways.description,
  supportsOta: gateways.supportsOta,
  queueFree: gateways.queueFree,
  queueFreeAt: gateways.queueFreeAt,
  revokedAt: gateways.revokedAt,
  createdAt: gateways.createdAt,
};

const gatewayRepository = {

  async findAll(tx = db) {
    return tx
      .select(publicColumns)
      .from(gateways)
      .orderBy(asc(gateways.id));
  },

  async findById(id, tx = db) {
    const [gateway] = await tx
      .select(publicColumns)
      .from(gateways)
      .where(eq(gateways.id, id));

    return gateway ?? null;
  },

  async create(values, tx = db) {
    const [gateway] = await tx
      .insert(gateways)
      .values(values)
      .returning(publicColumns);

    return gateway;
  },

  async update(id, values, tx = db) {
    const [gateway] = await tx
      .update(gateways)
      .set(values)
      .where(eq(gateways.id, id))
      .returning(publicColumns);

    return gateway ?? null;
  },

  async findByApiKeyHash(apiKeyHash, tx = db) {
    const [gateway] = await tx
      .select({
        id: gateways.id,
        description: gateways.description,
        supportsOta: gateways.supportsOta,
      })
      .from(gateways)
      .where(and(
        eq(gateways.apiKeyHash, apiKeyHash),
        isNull(gateways.revokedAt),
      ));

    return gateway ?? null;
  },

  async setQueueFree(id, queueFree, tx = db) {
    await tx
      .update(gateways)
      .set({ queueFree, queueFreeAt: new Date() })
      .where(eq(gateways.id, id));
  },

};

export default gatewayRepository;
