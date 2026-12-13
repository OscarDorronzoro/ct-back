import { z } from 'zod';

import { idParams } from '../../shared/validation/common';
import {
  MAX_FENCES, MAX_RULES, MAX_TRANSITION_MIN,
} from './fenceProgram.util';

export const programParams = idParams('groupId');

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');
const date = z.iso.date();
const fenceIndex = z.number().int().min(0).max(MAX_FENCES - 1);
const unique = (values) => new Set(values).size === values.length;

// Common to every rule: the fence it sets, from..to (local time; the same = all day, from > to
// crosses midnight), and the transition before it starts, toward the fence plus the corridor
const ruleFields = {
  name: z.string().trim().max(50).nullish(),
  fence: fenceIndex,
  from: time.default('00:00'),
  to: time.default('00:00'),
  transitionMin: z.number().int().min(0).max(MAX_TRANSITION_MIN)
    .default(0),
  corridor: fenceIndex.nullish().transform((value) => value ?? null),
};

const rule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily'), ...ruleFields }),
  z.object({
    kind: z.literal('weekdays'),
    ...ruleFields,
    // 0 = Sunday
    days: z.array(z.number().int().min(0).max(6)).min(1).refine(unique, 'repeated day'),
  }),
  z.object({
    kind: z.literal('monthDays'),
    ...ruleFields,
    days: z.array(z.number().int().min(1).max(31)).min(1).refine(unique, 'repeated day'),
  }),
  z.object({
    kind: z.literal('cycle'),
    ...ruleFields,
    // Every `length` days from `start`, the days fromDay..toDay of the cycle (0 = the first)
    start: date,
    length: z.number().int().min(1).max(255),
    fromDay: z.number().int().min(0).max(254),
    toDay: z.number().int().min(0).max(254),
  }).refine((r) => r.fromDay <= r.toDay && r.toDay < r.length, {
    message: 'fromDay <= toDay < length', path: ['toDay'],
  }),
  z.object({
    kind: z.literal('dates'),
    ...ruleFields,
    fromDate: date,
    toDate: date,
  }).refine((r) => r.fromDate <= r.toDate, { message: 'must not be before fromDate', path: ['toDate'] }),
]);

// The program a group edits. The fences name zones by their id; the rules name fences by their
// position in `fences`. What only the whole program can tell (a fence of a rule that doesn't
// exist, zones too big, transitions between fences that don't touch) is checked to publish.
export const draftSchema = z.object({
  // Minutes from UTC (-180 = UTC-3)
  tzMin: z.number().int().min(-720).max(840)
    .default(-180),
  fences: z.array(z.object({
    name: z.string().trim().min(1).max(50),
    zoneIds: z.array(z.number().int().positive()).min(1).refine(unique, 'repeated zone'),
  })).max(MAX_FENCES),
  defaultFence: fenceIndex.nullish().transform((value) => value ?? null),
  rules: z.array(rule).max(MAX_RULES).default([]),
});

// GET .../preview?date=YYYY-MM-DD: the day of the draft (today by default, in its time zone)
export const previewQuery = z.object({
  date: date.optional(),
});

// Gateway: GET /api/rf/programs/:group/:version
export const programFileParams = z.object({
  group: z.coerce.number().int().min(1).max(255),
  version: z.coerce.number().int().min(1).max(65535),
});
