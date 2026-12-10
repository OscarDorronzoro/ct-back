import { z } from 'zod';

import { idParams } from '../../shared/validation/common';

export const gatewayParams = idParams('gatewayId');

const description = z.string().trim().min(1).max(100);

export const createGatewayBody = z.object({
  description,
  // Serves firmware updates (OTA) to the collars
  supportsOta: z.boolean().default(false),
});

// active: false revokes it (its key stops working); true enables it again
export const updateGatewayBody = z.object({
  description,
  supportsOta: z.boolean(),
  active: z.boolean(),
});
