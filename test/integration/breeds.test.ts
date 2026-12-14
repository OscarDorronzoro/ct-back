import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';

beforeEach(resetDatabase);
afterAll(closeDatabase);

describe('breeds', () => {
  it('creates a breed and lists it', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    const res = await client.post('/api/breeds', { name: 'Aberdeen Angus' });

    expect(res.status).toBe(201);
    expect(res.body.breed).toMatchObject({ name: 'Aberdeen Angus' });
    const list = await client.get('/api/breeds');
    expect(list.body.map((b: { name: string }) => b.name)).toEqual(['Aberdeen Angus']);
  });

  it('rejects a repeated name, when creating and when renaming', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    await client.post('/api/breeds', { name: 'Hereford' });
    const angus = (await client.post('/api/breeds', { name: 'Aberdeen Angus' })).body.breed;

    const repeated = await client.post('/api/breeds', { name: 'Hereford' });
    const renamed = await client.put(`/api/breeds/${angus.id}`, { name: 'Hereford' });

    expect(repeated.status).toBe(409);
    expect(repeated.body.error).toBe('BREED_ALREADY_EXISTS');
    expect(renamed.status).toBe(409);
    expect(renamed.body.error).toBe('BREED_ALREADY_EXISTS');
  });

  it('renames a breed, also keeping its own name', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    const { breed } = (await client.post('/api/breeds', { name: 'Holando' })).body;

    const same = await client.put(`/api/breeds/${breed.id}`, { name: 'Holando' });
    const renamed = await client.put(`/api/breeds/${breed.id}`, { name: 'Holando Argentino' });

    expect(same.status).toBe(200);
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: breed.id, name: 'Holando Argentino' });
  });

  it('reads a breed and deletes it', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    const { breed } = (await client.post('/api/breeds', { name: 'Jersey' })).body;

    expect((await client.get(`/api/breeds/${breed.id}`)).body).toMatchObject({ name: 'Jersey' });
    expect((await client.delete(`/api/breeds/${breed.id}`)).status).toBe(204);
    expect((await client.get(`/api/breeds/${breed.id}`)).status).toBe(404);
    expect((await client.delete(`/api/breeds/${breed.id}`)).status).toBe(404);
  });
});
