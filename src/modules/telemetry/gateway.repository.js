import { eq, and, isNull } from 'drizzle-orm';

import db from '../../shared/db/drizzle';
import gateways from './gateway.schema';

const gatewayRepository = {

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
