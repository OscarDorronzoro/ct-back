import { z } from 'zod';

import { idParams } from '../../shared/validation/common';

export const cowParams = idParams('cowId');

// GET /api/analytics/cows/:cowId/behavior. Default: the last 30 days
export const cowBehaviorQuery = z.object({
  days: z.coerce.number().int().min(1).max(366)
    .default(30),
});
