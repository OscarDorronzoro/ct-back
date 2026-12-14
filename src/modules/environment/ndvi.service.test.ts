import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';

import ndviService from './ndvi.service';
import ndviRepository from './ndvi.repository';
import copernicusClient, { isConfigured } from './copernicus.client';

vi.mock('./ndvi.repository', () => ({
  default: { findZones: vi.fn(), findLastAcquiredOn: vi.fn(), upsertMany: vi.fn() },
}));
vi.mock('./copernicus.client', () => ({
  isConfigured: vi.fn(),
  default: { fetchNdviStatistics: vi.fn() },
}));

const NOW = new Date('2026-06-15T12:00:00Z');

// One clear day over the whole zone (1 ha = 100 pixels of 10 x 10 m)
const clearDay = (day: string) => ({
  interval: { from: `${day}T00:00:00Z`, to: `${day}T23:59:59Z` },
  outputs: {
    ndvi: {
      bands: {
        B0: {
          stats: {
            min: 0.2, max: 0.8, mean: 0.6, stDev: 0.1, sampleCount: 100, noDataCount: 0,
          },
        },
      },
    },
  },
});

const zone = (id: number) => ({
  id, areaM2: 10_000, epsg: 32721, geometry: { type: 'Polygon', coordinates: [] },
});

describe('ndviService.sync', () => {
  beforeEach(() => {
    vi.mocked(isConfigured).mockReturnValue(true);
    vi.mocked(ndviRepository.findLastAcquiredOn).mockResolvedValue('2026-06-10');
    vi.mocked(ndviRepository.upsertMany).mockImplementation(async (rows) => rows.length);
  });

  it('does nothing without Copernicus credentials', async () => {
    vi.mocked(isConfigured).mockReturnValue(false);

    expect(await ndviService.sync(NOW)).toEqual({ skipped: expect.any(String) });
    expect(ndviRepository.findZones).not.toHaveBeenCalled();
  });

  it('stores the clear images of each zone', async () => {
    vi.mocked(ndviRepository.findZones).mockResolvedValue([zone(1), zone(2)]);
    vi.mocked(copernicusClient.fetchNdviStatistics)
      .mockResolvedValueOnce([clearDay('2026-06-11'), clearDay('2026-06-12')])
      .mockResolvedValueOnce([clearDay('2026-06-12')]);

    expect(await ndviService.sync(NOW)).toEqual({ zones: 2, images: 3, failed: 0 });

    const [rows] = vi.mocked(ndviRepository.upsertMany).mock.calls[0];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      zoneId: 1, source: 'copernicus-sentinel-2', fetchedAt: NOW,
    });
  });

  it('asks from some days before the last image it has', async () => {
    vi.mocked(ndviRepository.findZones).mockResolvedValue([zone(1)]);
    vi.mocked(copernicusClient.fetchNdviStatistics).mockResolvedValue([]);

    await ndviService.sync(NOW);

    const [request] = vi.mocked(copernicusClient.fetchNdviStatistics).mock.calls[0] as unknown as [
      { id: number, epsg: number, from: Date, to: Date },
    ];
    expect(request).toMatchObject({ id: 1, epsg: 32721 });
    expect(request.from.getTime()).toBeLessThan(new Date('2026-06-10T00:00:00Z').getTime());
    expect(request.to.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('asks a whole year in several requests for a zone without images', async () => {
    vi.mocked(ndviRepository.findZones).mockResolvedValue([zone(1)]);
    vi.mocked(ndviRepository.findLastAcquiredOn).mockResolvedValue(null);
    vi.mocked(copernicusClient.fetchNdviStatistics).mockResolvedValue([clearDay('2026-01-01')]);

    // 365 days in ranges of 90: 5 requests, one image each
    expect(await ndviService.sync(NOW)).toEqual({ zones: 1, images: 5, failed: 0 });
    expect(copernicusClient.fetchNdviStatistics).toHaveBeenCalledTimes(5);
  });

  it('goes on with the other zones when one fails', async () => {
    vi.mocked(ndviRepository.findZones).mockResolvedValue([zone(1), zone(2)]);
    vi.mocked(copernicusClient.fetchNdviStatistics)
      .mockRejectedValueOnce(new Error('Copernicus statistics failed: 503'))
      .mockResolvedValueOnce([clearDay('2026-06-12')]);

    expect(await ndviService.sync(NOW)).toEqual({ zones: 1, images: 1, failed: 1 });
    expect(ndviRepository.upsertMany).toHaveBeenCalledTimes(1);
  });
});
