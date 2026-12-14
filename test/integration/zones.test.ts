import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';

beforeEach(resetDatabase);
afterAll(closeDatabase);

const PADDOCK = 2;
const EXCLUSION = 6;
const square = [[-32.96, -61.2], [-32.96, -61.19], [-32.97, -61.19], [-32.97, -61.2]];

describe('zones', () => {
  it('creates a zone, reads it back as it was drawn, edits it and deletes it', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    // The closing vertex, equal to the first one, is dropped
    const created = await client.post('/api/zones', {
      name: ' Potrero 1 ', zoneTypeId: PADDOCK, points: [...square, square[0]],
    });
    expect(created.status).toBe(201);
    const { zone } = created.body;
    expect(zone).toMatchObject({ name: 'Potrero 1', zoneTypeId: PADDOCK, description: null });

    const read = await client.get(`/api/zones/${zone.id}`);
    expect(read.body.points).toEqual(square);

    const edited = await client.put(`/api/zones/${zone.id}`, { description: 'Al norte' });
    expect(edited.status).toBe(200);
    expect(edited.body.zone).toMatchObject({ name: 'Potrero 1', description: 'Al norte' });

    expect((await client.delete(`/api/zones/${zone.id}`)).status).toBe(204);
    expect((await client.get(`/api/zones/${zone.id}`)).status).toBe(404);
    expect((await client.delete(`/api/zones/${zone.id}`)).status).toBe(404);
    expect((await client.put(`/api/zones/${zone.id}`, { name: 'Otro' })).status).toBe(404);
  });

  it('lists the zones, also of a type, and the types', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    await client.post('/api/zones', { name: 'Potrero', zoneTypeId: PADDOCK, points: square });
    await client.post('/api/zones', { name: 'Laguna', zoneTypeId: EXCLUSION, points: square });

    const all = (await client.get('/api/zones')).body.map((z: { name: string }) => z.name);
    expect(all.sort()).toEqual(['Laguna', 'Potrero']);
    const exclusions = (await client.get(`/api/zones?zoneTypeId=${EXCLUSION}`)).body;
    expect(exclusions.map((z: { name: string }) => z.name)).toEqual(['Laguna']);

    const types = (await client.get('/api/zones/types')).body;
    expect(types).toContainEqual(expect.objectContaining({ id: EXCLUSION, name: 'exclusion' }));
  });

  it('rejects a polygon whose edges cross, an unknown type and too few vertices', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    // A bow tie
    const crossed = [square[0], square[2], square[1], square[3]];

    const bowTie = await client.post('/api/zones', { name: 'Moño', zoneTypeId: PADDOCK, points: crossed });
    expect(bowTie.status).toBe(400);
    expect(bowTie.body.error).toBe('INVALID_ZONE');
    expect((await client.post('/api/zones', { name: 'X', zoneTypeId: 99, points: square })).body.error)
      .toBe('INVALID_ZONE');
    expect((await client.post('/api/zones', { name: 'X', zoneTypeId: PADDOCK, points: square.slice(0, 2) }))
      .status).toBe(400);
  });

  it('lets everyone read them, but only who manages zones change them', async () => {
    const { client: viewer } = await loggedIn('vera', ['viewer']);

    expect((await viewer.get('/api/zones')).status).toBe(200);
    expect((await viewer.post('/api/zones', { name: 'X', zoneTypeId: PADDOCK, points: square })).status)
      .toBe(403);
  });
});
