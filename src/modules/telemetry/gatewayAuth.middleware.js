import logger from '../../shared/utils/logger';
import gatewayRepository from './gateway.repository';
import { hashApiKey } from './gatewayApiKey.util';

export default async function gatewayAuth(req, res, next) {
  // const ipOri = req.headers['x-forwarded-for'];
  // const ipProxy = req.socket.remoteAddress;
  const { ip } = req;

  const apiKey = req.header('X-API-Key');

  if (!apiKey) {
    logger.debug(`[${ip}] Invalid auth. No API_KEY`);
    return res.sendStatus(401);
  }

  try {
    const gateway = await gatewayRepository.findByApiKeyHash(hashApiKey(apiKey));

    if (!gateway) {
      logger.warn(`[${ip}] Invalid auth. Gateway not found`);
      return res.sendStatus(401);
    }
    req.gateway = gateway;

    logger.debug(`[${ip}] API KEY is correct. Gateway ${gateway?.id}`);

    return next();
  } catch (err) {
    logger.error(err);
    return res.status(500)
      .json({ error: 'Internal server error' });
  }
}
