import { z } from 'zod';

import { idParams, firmwareVersionSchema } from '../../shared/validation/common';
import { MIN_BOARD_VERSION, MAX_BOARD_VERSION, DEFAULT_BOARD_VERSION } from './board.constants';

export const firmwareParams = idParams('firmwareId');

const boardVersion = z.coerce.number().int().min(MIN_BOARD_VERSION).max(MAX_BOARD_VERSION);

// Gateway download: the LoRa code of the firmware
export const firmwareCodeParams = z.object({
  code: z.coerce.number().int().min(1).max(255),
});

// Gateways before boards don't send it: the prototype
export const firmwareDownloadQuery = z.object({
  boardVersion: boardVersion.default(DEFAULT_BOARD_VERSION),
});

// Multipart form; the .bin file is optional (a firmware only documented) and checked by
// firmwareService
export const createFirmwareBody = z.object({
  code: z.coerce.number().int().min(1).max(255),
  version: firmwareVersionSchema,
  boardVersion,
  notes: z.string().optional().transform((value) => value || null),
});
