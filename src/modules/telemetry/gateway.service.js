import gatewayRepository from './gateway.repository';
import { generateApiKey, hashApiKey } from './gatewayApiKey.util';

const gatewayService = {

  async getAll() {
    return gatewayRepository.findAll();
  },

  async get(id) {
    return gatewayRepository.findById(id);
  },

  // Returns the API key: the only time it is shown
  async create({ description, supportsOta }) {
    const apiKey = generateApiKey();
    const gateway = await gatewayRepository.create({
      description, supportsOta, apiKeyHash: hashApiKey(apiKey),
    });

    return { gateway, apiKey };
  },

  async update(id, { description, supportsOta, active }) {
    const current = await gatewayRepository.findById(id);

    if (!current) {
      return null;
    }

    // Revoked: keeps the date it was revoked first
    let revokedAt = null;
    if (!active) {
      revokedAt = current.revokedAt ?? new Date();
    }

    return gatewayRepository.update(id, { description, supportsOta, revokedAt });
  },

  // A new API key: the previous one stops working at once. Returns it: the only time it is shown.
  async rotateApiKey(id) {
    const apiKey = generateApiKey();
    const gateway = await gatewayRepository.update(id, { apiKeyHash: hashApiKey(apiKey) });

    return gateway ? { gateway, apiKey } : null;
  },

};

export default gatewayService;
