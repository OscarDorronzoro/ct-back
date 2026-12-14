import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase, query } from './helpers/database';
import { loggedIn, createGateway } from './helpers/fixtures';
import { gatewayClient } from './helpers/api';
import rawRfMessageService from '../../src/modules/telemetry/rawRfMessage.service';

beforeEach(resetDatabase);
afterAll(closeDatabase);

const MINUTE = 60_000;

// From two hours ago until now: the positions of the setup, at any time of the day
const lastHours = () => `dateFrom=${new Date(Date.now() - 120 * MINUTE).toISOString()}`;

// A collar on a cow, and its positions some minutes ago (~110 m apart, one after another)
async function setup(minutesAgo: number[]) {
  // Creating collars and cows: two roles
  const { client } = await loggedIn('ana', ['admin']);
  const { collar } = (await client.post('/api/collars', { code: 12 })).body;
  const { cow } = (await client.post('/api/cows', {
    alias: 'Aurora', currentCollarId: collar.id,
  })).body;
  // The cow wore it before the positions: a position belongs to the cow of the collar at its time
  await query("UPDATE cow_collar_assignments SET date_from = now() - interval '1 day'");
  const gateway = gatewayClient(await createGateway());

  // eslint-disable-next-line no-restricted-syntax
  for (const [i, minutes] of minutesAgo.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const res = await gateway.send({
      collarId: 12,
      type: 'pos',
      integrity: 'ok',
      recordedAt: new Date(Date.now() - minutes * MINUTE).toISOString(),
      latitude: -32.97 + i * 0.001,
      longitude: -61.208,
      hdop: 1.2,
      voltage: 3.9,
      rssi: -80,
      snr: 8,
    });
    expect(res.status).toBe(202);
  }
  await rawRfMessageService.processPendingMessages();

  return { client, collar, cow };
}

describe('positions', () => {
  it('lists the positions of a range', async () => {
    const { client } = await setup([30, 20, 10]);

    expect((await client.get(`/api/positions?${lastHours()}`)).body).toHaveLength(3);
    const from = new Date(Date.now() - 25 * MINUTE).toISOString();
    const to = new Date(Date.now() - 15 * MINUTE).toISOString();
    const range = (await client.get(`/api/positions?dateFrom=${from}&dateTo=${to}`)).body;
    expect(range).toHaveLength(1);

    expect((await client.get(`/api/positions?dateFrom=${to}&dateTo=${from}`)).status).toBe(400);
  });

  it('lists the positions of today by default', async () => {
    // Yesterday (a day and some minutes ago) and right now
    const { client } = await setup([24 * 60 + 5, 0]);

    const today = (await client.get('/api/positions')).body;
    expect(today).toHaveLength(1);
    expect(new Date(today[0].recordedAt).getTime()).toBeGreaterThan(Date.now() - MINUTE);
  });

  it('gives the latest position of each collar, not older than asked', async () => {
    const { client, collar } = await setup([90, 30]);

    const latest = (await client.get('/api/positions/latest')).body;
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({ collarId: collar.id });
    expect(new Date(latest[0].recordedAt).getTime()).toBeGreaterThan(Date.now() - 31 * MINUTE);
    // The last hour: the one of 30 minutes ago
    expect((await client.get('/api/positions/latest?maxAgeHours=1')).body).toHaveLength(1);
    expect((await client.get('/api/positions/latest?maxAgeHours=0')).status).toBe(400);
  });

  it('adds up the distance of each collar in the range', async () => {
    const { client, collar } = await setup([30, 20, 10]);

    const [distance] = (await client.get(`/api/positions/distance?collarId=${collar.id}&${lastHours()}`)).body;
    expect(distance).toMatchObject({ positions: 3 });
    // Two steps of ~111 m
    expect(Number(distance.meters)).toBeGreaterThan(200);
    expect(Number(distance.meters)).toBeLessThan(250);
    expect((await client.get('/api/positions/distance?collarId=999')).body).toEqual([]);
  });

  it('opens a position with its cow, collar, battery and signal', async () => {
    const { client, collar, cow } = await setup([10]);
    const [position] = (await client.get(`/api/positions?${lastHours()}`)).body;

    const details = (await client.get(`/api/positions/${position.id}`)).body;
    expect(details).toMatchObject({
      position: { id: position.id },
      collar: { id: collar.id, code: 12 },
      cow: { id: cow.id, alias: 'Aurora' },
      battery: { voltage: 3.9 },
      signal: { rssi: -80, snr: 8, relay: null },
      state: { status: 'awake' },
    });
    expect((await client.get('/api/positions/999999')).status).toBe(404);
  });
});
