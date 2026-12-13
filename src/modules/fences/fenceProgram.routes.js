import { Router } from 'express';

import fenceProgramController from './fenceProgram.controller';
import authorize from '../identity/authorize.middleware';
import validate from '../../shared/middleware/validate.middleware';
import { programParams, draftSchema, previewQuery } from './fenceProgram.validator';

const fenceProgramRouter = Router();
const controller = fenceProgramController();

// The program of a group of cows (its id): reading it needs to see the cows; editing it, to
// manage the fences, which sends commands to the collars
fenceProgramRouter.use(authorize('cows:read'));

fenceProgramRouter
  .get('/:groupId', validate({ params: programParams }), controller.get)
  .get(
    '/:groupId/preview',
    validate({ params: programParams, query: previewQuery }),
    controller.preview,
  )
  .put(
    '/:groupId',
    authorize('fences:manage'),
    validate({ params: programParams, body: draftSchema }),
    controller.put,
  )
  .post(
    '/:groupId/publish',
    authorize('fences:manage'),
    validate({ params: programParams }),
    controller.publish,
  )
  .delete(
    '/:groupId',
    authorize('fences:manage'),
    validate({ params: programParams }),
    controller.del,
  );

export default fenceProgramRouter;
