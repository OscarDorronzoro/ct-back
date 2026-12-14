import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase, query } from './helpers/database';
import { loggedIn, createGateway } from './helpers/fixtures';
import { gatewayClient } from './helpers/api';
import rawRfMessageService from '../../src/modules/telemetry/rawRfMessage.service';
import dwService from '../../src/modules/analytics/dw.service';

beforeEach(resetDatabase);
afterAll(closeDatabase);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Noon of the farm (UTC-3) two days ago: a whole day, far from midnight
function twoDaysAgoAtNoon() {
  const farmToday = new Date(Date.now() - 3 * 60 * MINUTE).toISOString().slice(0, 10);
  return new Date(new Date(`${farmToday}T15:00:00Z`).getTime() - 2 * DAY);
}

// A cow that rests 30 minutes in one place and then walks ~110 m every 10 minutes
async function cowWithATrack() {
  const { client } = await loggedIn('ana', ['admin']);
  const { collar } = (await client.post('/api/collars', { code: 12 })).body;
  const { cow } = (await client.post('/api/cows', {
    alias: 'Aurora', currentCollarId: collar.id,
  })).body;
  await query("UPDATE cow_collar_assignments SET date_from = now() - interval '7 days'");

  const start = twoDaysAgoAtNoon();
  const latitudes = [0, 0, 0, 0, 0.001, 0.002, 0.003].map((d) => -32.97 + d);
  const gateway = gatewayClient(await createGateway());

  // eslint-disable-next-line no-restricted-syntax
  for (const [i, latitude] of latitudes.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const res = await gateway.send({
      collarId: 12,
      type: 'pos',
      integrity: 'ok',
      recordedAt: new Date(start.getTime() + i * 10 * MINUTE).toISOString(),
      latitude,
      longitude: -61.208,
      hdop: 1.0,
      voltage: 3.9 - i * 0.01,
      rssi: -80,
      snr: 8,
    });
    expect(res.status).toBe(202);
  }
  await rawRfMessageService.processPendingMessages();

  return { cow, collar, day: start.toISOString().slice(0, 10) };
}

describe('data warehouse refresh', () => {
  it('turns the positions of a cow into its stops and its day of activity', async () => {
    const { cow, collar, day } = await cowWithATrack();

    const stats = await dwService.refresh();

    expect(stats).toMatchObject({ cows: 1, positions: 7, batteryDays: 1 });
    expect(stats.stops).toBeGreaterThanOrEqual(1);

    const [stop] = await query(
      'SELECT duration_min, positions FROM dw.fact_stop WHERE cow_id = $1 ORDER BY started_at',
      [cow.id],
    );
    expect(stop).toMatchObject({ positions: 4 });
    expect(Number(stop.duration_min)).toBeCloseTo(30);

    const [activity] = await query(
      "SELECT to_char(date_key, 'YYYY-MM-DD') AS day, positions, distance_m, raw_distance_m "
        + 'FROM dw.fact_daily_activity WHERE cow_id = $1',
      [cow.id],
    );
    expect(activity).toMatchObject({ day, positions: 7 });
    // Three steps of ~111 m; the last one could still be a GPS jump (nothing confirms it): the
    // filtered distance leaves it out
    expect(Number(activity.raw_distance_m)).toBeCloseTo(333, -1);
    expect(Number(activity.distance_m)).toBeCloseTo(222, -1);

    const [battery] = await query(
      'SELECT readings, cow_id, percent FROM dw.fact_battery_daily WHERE collar_id = $1',
      [collar.id],
    );
    expect(battery).toMatchObject({ readings: 7, cow_id: cow.id });

    expect(await query('SELECT alias FROM dw.dim_cow')).toEqual([{ alias: 'Aurora' }]);
    expect(await query('SELECT code FROM dw.dim_collar')).toEqual([{ code: 12 }]);
    expect((await query('SELECT 1 FROM dw.dim_date WHERE date_key = $1', [day]))).toHaveLength(1);
  });

  it('can run again without counting anything twice', async () => {
    const { cow } = await cowWithATrack();

    await dwService.refresh();
    await dwService.refresh();

    const count = async (table: string) => Number((await query(
      `SELECT count(*) AS n FROM dw.${table} WHERE cow_id = $1`,
      [cow.id],
    ))[0].n);
    expect(await count('fact_daily_activity')).toBe(1);
    expect(await count('fact_stop')).toBe(1);
    expect(await count('fact_battery_daily')).toBe(1);
  });

  it('keeps a record of each run', async () => {
    await cowWithATrack();

    await dwService.refresh();

    const runs = await query('SELECT finished_at, stats, error FROM dw.etl_runs');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ error: null, stats: { cows: 1, positions: 7 } });
    expect(runs[0].finished_at).not.toBeNull();
  });

  it('has nothing to do without positions', async () => {
    expect(await dwService.refresh()).toEqual({
      cows: 0, positions: 0, stops: 0, visits: 0, days: 0, batteryDays: 0,
    });
  });
});
