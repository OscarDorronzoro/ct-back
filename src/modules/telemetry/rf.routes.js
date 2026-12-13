import { Router } from 'express';
import rawRfMsgController from './rawRfMessage.controller';

import gatewayAuth from './gatewayAuth.middleware';
import authenticateUser from '../identity/authenticateUser.middleware';
import validate from '../../shared/middleware/validate.middleware';
import { commandResultsBody, commandPollBody } from '../devices/command.validator';
import { firmwareCodeParams, firmwareDownloadQuery } from '../devices/firmware.validator';
import rawRfMessageValidator, { rawRfMessageListQuery } from './rawRfMessage.validator';
import fenceProgramController from '../fences/fenceProgram.controller';
import { programFileParams } from '../fences/fenceProgram.validator';

const rfRouter = Router();
const rawRfMessageController = rawRfMsgController();
const programController = fenceProgramController();

rfRouter
  .get('/', authenticateUser, validate({ query: rawRfMessageListQuery }), rawRfMessageController.get)
  .post('/', gatewayAuth, validate({ body: rawRfMessageValidator }), rawRfMessageController.post)
  .post(
    '/commands/results',
    gatewayAuth,
    validate({ body: commandResultsBody }),
    rawRfMessageController.postResults,
  )
  .post(
    '/commands/poll',
    gatewayAuth,
    validate({ body: commandPollBody }),
    rawRfMessageController.pollCommands,
  )
  .get(
    '/firmwares/:code',
    gatewayAuth,
    validate({ params: firmwareCodeParams, query: firmwareDownloadQuery }),
    rawRfMessageController.getFirmware,
  )
  .get(
    '/programs/:group/:version',
    gatewayAuth,
    validate({ params: programFileParams }),
    programController.getFile,
  );

export default rfRouter;
