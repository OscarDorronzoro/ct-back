import {
  describe, it, expect, vi, beforeEach, afterEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase, query } from './helpers/database';
import { loggedIn } from './helpers/fixtures';
import { apiClient } from './helpers/api';
import weatherService from '../../src/modules/environment/weather.service';
import ndviService from '../../src/modules/environment/ndvi.service';

beforeEach(resetDatabase);
afterAll(closeDatabase);

// The outside services (Open-Meteo, Copernicus) answer through a fake fetch; the rest is real
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const PADDOCK = 2;
const EXCLUSION = 6;
// ~1.1 x 0.9 km: about 10,000 pixels of 10 m
const square = [[-32.96, -61.2], [-32.96, -61.19], [-32.97, -61.19], [-32.97, -61.2]];

const HOUR = 3600_000;
const NOW = new Date(Math.floor(Date.now() / HOUR) * HOUR);

// Open-Meteo: the hours given (unix seconds), all with data except where `missing`
function openMeteo(times: Date[], missing: number[] = []) {
  const value = (v: number) => times.map((_, i) => (missing.includes(i) ? null : v));
  return {
    latitude: -32.965,
    longitude: -61.195,
    hourly: {
      time: times.map((t) => t.getTime() / 1000),
      temperature_2m: value(21.5),
      apparent_temperature: value(22),
      relative_humidity_2m: value(60),
      precipitation: value(0),
      weather_code: value(1),
      cloud_cover: value(20),
      pressure_msl: value(1013),
      wind_speed_10m: value(12),
      wind_gusts_10m: value(25),
      wind_direction_10m: value(180),
    },
  };
}

async function createZones() {
  const { client } = await loggedIn('ana', ['admin']);
  await client.post('/api/zones', { name: 'Potrero', zoneTypeId: PADDOCK, points: square });
  await client.post('/api/zones', { name: 'Laguna', zoneTypeId: EXCLUSION, points: square });
  return client;
}

describe('weather', () => {
  it('needs a zone to know where the farm is', async () => {
    expect(await weatherService.sync(NOW)).toEqual({ skipped: expect.any(String) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stores the past hours with data and serves them', async () => {
    const client = await createZones();
    expect((await client.get('/api/weather/latest')).status).toBe(404);

    // Two hours ago, one hour ago (no data yet), now, and a forecast hour
    const hours = [-2, -1, 0, 1].map((h) => new Date(NOW.getTime() + h * HOUR));
    fetchMock.mockResolvedValueOnce(json(openMeteo(hours, [1])));

    expect(await weatherService.sync(NOW)).toMatchObject({ stored: 2 });

    // At the center of the zones
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(Number(url.searchParams.get('latitude'))).toBeCloseTo(-32.965);
    expect(Number(url.searchParams.get('longitude'))).toBeCloseTo(-61.195);

    const latest = (await client.get('/api/weather/latest')).body;
    expect(latest).toMatchObject({ temperature: 21.5, windGusts: 25 });
    expect(new Date(latest.observedAt)).toEqual(NOW);

    const from = new Date(NOW.getTime() - 3 * HOUR).toISOString();
    const to = new Date(NOW.getTime() + HOUR).toISOString();
    expect((await client.get(`/api/weather?dateFrom=${from}&dateTo=${to}`)).body).toHaveLength(2);
  });

  it('asks again from the day before its last hour, updating what it had', async () => {
    await createZones();
    const hour = new Date(NOW.getTime() - HOUR);
    fetchMock.mockImplementation(async () => json(openMeteo([hour])));

    await weatherService.sync(NOW);
    await weatherService.sync(NOW);

    const url = new URL(fetchMock.mock.calls[1][0]);
    const dayBefore = new Date(hour.getTime() - 24 * HOUR).toISOString().slice(0, 10);
    expect(url.searchParams.get('start_date')).toBe(dayBefore);
    expect(await query('SELECT 1 FROM weather_observations')).toHaveLength(1);
  });

  it('needs a session', async () => {
    expect((await apiClient().get('/api/weather/latest')).status).toBe(401);
  });
});

describe('vegetation index (NDVI)', () => {
  const clearDay = (day: string, mean: number) => ({
    interval: { from: `${day}T00:00:00Z`, to: `${day}T23:59:59Z` },
    outputs: {
      ndvi: {
        bands: {
          B0: {
            stats: {
              min: 0.2, max: 0.8, mean, stDev: 0.1, sampleCount: 10_400, noDataCount: 0,
            },
          },
        },
      },
    },
  });

  // Copernicus: a token, and one clear image on the last day of each range asked
  const copernicus = async (url: string, init: { body: string }) => {
    if (url.includes('/token')) {
      return json({ access_token: 'abc', expires_in: 600 });
    }
    const { to } = JSON.parse(init.body).aggregation.timeRange;
    const lastDay = new Date(new Date(to).getTime() - 24 * HOUR).toISOString().slice(0, 10);
    return json({ data: [clearDay(lastDay, 0.55)] });
  };

  beforeEach(() => {
    vi.stubEnv('COPERNICUS_CLIENT_ID', 'client');
    vi.stubEnv('COPERNICUS_CLIENT_SECRET', 'secret');
  });

  it('stores the clear images of the paddocks only, in their UTM zone', async () => {
    await createZones();
    fetchMock.mockImplementation(copernicus);

    const result = await ndviService.sync(NOW);

    // The paddock only (the lagoon isn't pasture); its first year in 5 requests of 90 days
    expect(result).toEqual({ zones: 1, images: 5, failed: 0 });
    const statistics = fetchMock.mock.calls.filter(([url]) => url.includes('/statistics'));
    expect(statistics).toHaveLength(5);
    const body = JSON.parse(statistics[0][1].body);
    // UTM 20S
    expect(body.input.bounds.properties.crs).toMatch(/EPSG\/0\/32720$/);

    const rows = await query(
      `SELECT to_char(acquired_on, 'YYYY-MM-DD') AS day, ndvi_mean, valid_fraction, source
       FROM zone_ndvi_observations ORDER BY acquired_on DESC`,
    );
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({
      day: NOW.toISOString().slice(0, 10), source: 'copernicus-sentinel-2', valid_fraction: 1,
    });
    expect(rows[0].ndvi_mean).toBeCloseTo(0.55);
  });

  it('asks only the last days once it has images, updating the ones it had', async () => {
    await createZones();
    fetchMock.mockImplementation(copernicus);

    await ndviService.sync(NOW);
    fetchMock.mockClear();
    await ndviService.sync(NOW);

    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/statistics'))).toHaveLength(1);
    expect(await query('SELECT 1 FROM zone_ndvi_observations')).toHaveLength(5);
  });
});
