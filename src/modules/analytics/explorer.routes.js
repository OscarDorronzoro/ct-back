import { Router } from 'express';

import explorerController from './explorer.controller';
import behaviorController from './behavior.controller';
import authorize from '../identity/authorize.middleware';
import validate from '../../shared/middleware/validate.middleware';
import { explorerQueryBody, explorerValuesQuery } from './explorer.validator';
import { cowParams, cowBehaviorQuery } from './behavior.validator';

const controller = explorerController();
const behavior = behaviorController();

// /api/analytics: everyone authenticated; each dataset asks for its own permission (catalog)
const explorerRouter = Router();

explorerRouter
  .get('/catalog', controller.getCatalog)
  // POST: the query is a JSON document, not a few query string parameters
  .post('/query', validate({ body: explorerQueryBody }), controller.postQuery)
  .get('/values', validate({ query: explorerValuesQuery }), controller.getValues)
  // Behavior and anomalies of a cow (machine learning models), for its card
  .get(
    '/cows/:cowId/behavior',
    authorize('map:read'),
    validate({ params: cowParams, query: cowBehaviorQuery }),
    behavior.getCowBehavior,
  );

export default explorerRouter;
