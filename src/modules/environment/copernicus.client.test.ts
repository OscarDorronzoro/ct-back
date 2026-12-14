import {
  describe, it, expect, vi, beforeEach, afterEach,
} from 'vitest';

// The token is kept in the module: each test imports a fresh copy
const load = async () => {
  vi.resetModules();
  return import('./copernicus.client');
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const tokenResponse = (expiresIn = 600) => json({ access_token: 'abc', expires_in: expiresIn });

const statistics = {
  data: [{
    interval: { from: '2026-06-12T00:00:00Z', to: '2026-06-13T00:00:00Z' },
    outputs: {
      ndvi: {
        bands: {
          B0: {
            stats: {
              mean: 0.6, min: 'NaN', sampleCount: 100, noDataCount: 4,
            },
          },
        },
      },
    },
  }],
};

const request = {
  geometry: { type: 'Polygon', coordinates: [] },
  epsg: 32721,
  from: new Date('2026-06-01T00:00:00Z'),
  to: new Date('2026-06-15T00:00:00Z'),
};

describe('copernicus client', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv('COPERNICUS_CLIENT_ID', 'client');
    vi.stubEnv('COPERNICUS_CLIENT_SECRET', 'secret');
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is configured only with both credentials', async () => {
    const { isConfigured } = await load();
    expect(isConfigured()).toBe(true);

    vi.stubEnv('COPERNICUS_CLIENT_SECRET', '');
    expect(isConfigured()).toBe(false);
  });

  it('asks the statistics with a token and returns its intervals', async () => {
    const { default: client } = await load();
    fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(json(statistics));

    const intervals = await client.fetchNdviStatistics(request);

    expect(intervals).toEqual(statistics.data);
    const [, statsInit] = fetchMock.mock.calls[1];
    expect(statsInit.headers.Authorization).toBe('Bearer abc');
    const body = JSON.parse(statsInit.body);
    expect(body.input.bounds.properties.crs).toMatch(/EPSG\/0\/32721$/);
    expect(body.aggregation.timeRange).toEqual({
      from: '2026-06-01T00:00:00.000Z', to: '2026-06-15T00:00:00.000Z',
    });
  });

  it('reuses the token until it is about to expire', async () => {
    vi.useFakeTimers({ now: new Date('2026-06-15T12:00:00Z'), toFake: ['Date'] });
    const { default: client } = await load();
    fetchMock.mockImplementation(async (url: string) => (
      url.includes('/token') ? tokenResponse(600) : json(statistics)));
    const tokenRequests = () => fetchMock.mock.calls
      .filter(([url]) => url.includes('/token')).length;

    await client.fetchNdviStatistics(request);
    vi.setSystemTime(new Date('2026-06-15T12:08:00Z'));
    await client.fetchNdviStatistics(request);
    expect(tokenRequests()).toBe(1);

    // Less than a minute left: a new one
    vi.setSystemTime(new Date('2026-06-15T12:09:30Z'));
    await client.fetchNdviStatistics(request);
    expect(tokenRequests()).toBe(2);
  });

  it('fails when the token is refused', async () => {
    const { default: client } = await load();
    fetchMock.mockResolvedValueOnce(json({ error: 'unauthorized_client' }, 401));

    await expect(client.fetchNdviStatistics(request)).rejects.toThrow('token request failed: 401');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails with what the API answered', async () => {
    const { default: client } = await load();
    fetchMock.mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(new Response('Too many requests', { status: 429 }));

    await expect(client.fetchNdviStatistics(request))
      .rejects.toThrow('statistics failed: 429 Too many requests');
  });

  it('rejects an answer that is not the expected one', async () => {
    const { default: client } = await load();
    fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(json({ data: 'x' }));

    await expect(client.fetchNdviStatistics(request)).rejects.toThrow();
  });
});
