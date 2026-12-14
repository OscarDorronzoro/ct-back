import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';

beforeEach(resetDatabase);
afterAll(closeDatabase);

describe('collars', () => {
  it('gives a free code when none is chosen, and refuses a code or a MAC in use', async () => {
    const { client } = await loggedIn('tito', ['technician']);

    const first = (await client.post('/api/collars', { mac: 'AA:BB:CC:DD:EE:01' })).body.collar;
    expect(first).toMatchObject({ code: 1, mac: 'aabbccddee01' });
    const second = (await client.post('/api/collars', { code: 7 })).body.collar;

    const sameCode = await client.post('/api/collars', { code: 7 });
    expect(sameCode.status).toBe(409);
    expect(sameCode.body.error).toBe('COLLAR_CODE_IN_USE');
    // The same MAC written another way
    expect((await client.post('/api/collars', { mac: 'aa-bb-cc-dd-ee-01' })).body.error).toBe('COLLAR_MAC_IN_USE');
    expect((await client.put(`/api/collars/${second.id}`, { code: 1 })).body.error).toBe('COLLAR_CODE_IN_USE');
    expect((await client.post('/api/collars', { mac: 'nope' })).status).toBe(400);
  });

  it('lists, edits and deletes a collar; its cow loses it', async () => {
    const { client } = await loggedIn('ana', ['admin']);
    const { collar } = (await client.post('/api/collars', { code: 12 })).body;
    const { cow } = (await client.post('/api/cows', { alias: 'Aurora', currentCollarId: collar.id })).body;

    const edited = await client.put(`/api/collars/${collar.id}`, { description: 'Reparado', firmwareVersion: 'v1.2' });
    expect(edited.body.collar).toMatchObject({ description: 'Reparado', firmwareVersion: '1.2.0' });
    expect((await client.get('/api/collars')).body).toHaveLength(1);
    expect((await client.get(`/api/collars/${collar.id}/events`)).body).toEqual([]);

    expect((await client.delete(`/api/collars/${collar.id}`)).status).toBe(204);
    expect((await client.get('/api/collars')).body).toEqual([]);
    expect((await client.get(`/api/cows/${cow.id}`)).body.collar).toBeNull();

    expect((await client.get(`/api/collars/${collar.id}`)).status).toBe(404);
    expect((await client.put(`/api/collars/${collar.id}`, { description: 'X' })).status).toBe(404);
    expect((await client.delete(`/api/collars/${collar.id}`)).status).toBe(404);
  });

  it('lets everyone read them, but only who configures collars change them', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    expect((await client.get('/api/collars')).status).toBe(200);
    expect((await client.post('/api/collars', { code: 3 })).status).toBe(403);
  });
});
