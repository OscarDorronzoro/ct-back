import { Router } from 'express';

import gatewayController from './gateway.controller';

import authorize from '../identity/authorize.middleware';
import validate from '../../shared/middleware/validate.middleware';
import { gatewayParams, createGatewayBody, updateGatewayBody } from './gateway.validator';

const gatewayRouter = Router();
const controller = gatewayController();

gatewayRouter.use(authorize('gateways:manage'));

gatewayRouter
  .get('/', controller.getAll)
  .get('/:gatewayId', validate({ params: gatewayParams }), controller.get)
  .post('/', validate({ body: createGatewayBody }), controller.post)
  .put('/:gatewayId', validate({ params: gatewayParams, body: updateGatewayBody }), controller.put)
  .post('/:gatewayId/api-key', validate({ params: gatewayParams }), controller.rotateApiKey);

export default gatewayRouter;
