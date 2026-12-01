import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { farmDateKey } from '../../src/modules/analytics/analytics.constants';
import { type ApiClient } from './helpers/api';
import { resetDatabase, query, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';

afterAll(closeDatabase);

const COW = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Days of the farm before today
const daysAgo = (n: number) => farmDateKey(new Date(Date.now() - n * DAY_MS));

let admin: ApiClient;

// What the daily run of ctml leaves: two days of behavior, one of them anomalous, and its run
beforeEach(async () => {
  await resetDatabase();
  ({ client: admin } = await loggedIn('admin', ['admin']));

  await query(
    'INSERT INTO dw.dim_cow (cow_id, alias, sex, deleted) VALUES ($1, $2, $3, false)',
    [COW, 'Ángela', 'female'],
  );
  await query(
    `INSERT INTO dw.fact_behavior_daily VALUES
       ($1, $3, 600, 600, 240, 1440),
       ($2, $3, 900, 400, 140, 1440)`,
    [daysAgo(2), daysAgo(1), COW],
  );
  await query(
    `INSERT INTO dw.fact_activity_anomaly VALUES
       ($1, $3, 0.42, false, '[]'),
       ($2, $3, 0.61, true,
        '[{"feature": "grazing_share", "direction": "low", "z": -2.8},
          {"feature": "distance_per_hour", "direction": "low", "z": -4.1}]')`,
    [daysAgo(2), daysAgo(1), COW],
  );
  await query(
    'INSERT INTO dw.ml_runs (started_at, finished_at, stats) VALUES ($1, now(), $2)',
    [new Date(Date.now() - 60_000), {}],
  );
});

describe('behavior of a cow', () => {
  it('gives each day with its behavior and its anomaly, the strongest deviation first', async () => {
    const res = await admin.get(`/api/analytics/cows/${COW}/behavior?days=7`);

    expect(res.status).toBe(200);
    expect(res.body.days.map((d: { date: string }) => d.date)).toEqual([daysAgo(2), daysAgo(1)]);
    expect(res.body.days[0]).toMatchObject({
      behavior: {
        restingMin: 600, grazingMin: 600, walkingMin: 240, observedMin: 1440,
      },
      anomaly: { isAnomaly: false, reasons: [] },
    });
    expect(res.body.days[1].anomaly.reasons.map((r: { label: string }) => r.label)).toEqual([
      'Caminó menos que lo habitual',
      'Menos tiempo de pastoreo',
    ]);
    expect(res.body.lastRun).toMatchObject({ ok: true });
  });

  it('leaves out the days before the period', async () => {
    const res = await admin.get(`/api/analytics/cows/${COW}/behavior?days=2`);

    expect(res.body.days.map((d: { date: string }) => d.date)).toEqual([daysAgo(1)]);
  });
});

describe('explorer', () => {
  const run = (body: object) => admin.post('/api/analytics/query', {
    dateFrom: daysAgo(10),
    dateTo: daysAgo(0),
    ...body,
  });

  it('counts the anomalous days by their main deviation', async () => {
    const res = await run({ dataset: 'anomalies', measures: ['anomalousDays', 'days'], dimensions: ['mainReason'] });

    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual(expect.arrayContaining([
      [{ value: 'distance_per_hour:low', label: 'Caminó menos que lo habitual' }, 1, 1],
      [{ value: 'none', label: 'Sin desvíos' }, 0, 1],
    ]));
  });

  it('gives the share of each behavior over the observed time, by cow', async () => {
    const res = await run({ dataset: 'behavior', measures: ['grazingShare', 'restingShare'], dimensions: ['cow'] });

    expect(res.status).toBe(200);
    // (600 + 400) / 2880 and (600 + 900) / 2880
    expect(res.body.rows).toEqual([[{ value: COW, label: 'Ángela' }, 34.72, 52.08]]);
  });
});
