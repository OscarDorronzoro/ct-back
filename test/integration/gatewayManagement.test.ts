import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { gatewayClient, type ApiClient } from './helpers/api';
import { resetDatabase, query, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';

afterAll(closeDatabase);

let technician: ApiClient;

beforeEach(async () => {
  await resetDatabase();
  technician = (await loggedIn('technician', ['technician'])).client;
});

// What a gateway posts: a message of a collar
const post = (apiKey: string) => gatewayClient(apiKey).send({
  collarId: 12, type: 'diag', integrity: 'ok', recordedAt: new Date().toISOString(),
});

async function create(body: object = { description: 'Galpón' }) {
  const res = await technician.post('/api/gateways', body);
  expect(res.status).toBe(201);
  return res.body as { gateway: { id: number }; apiKey: string };
}

describe('gateways', () => {
  it('are created with an API key shown only then, of which only the hash is stored', async () => {
    const { gateway, apiKey } = await create({ description: 'Galpón', supportsOta: true });

    expect(gateway).toMatchObject({ description: 'Galpón', supportsOta: true, revokedAt: null });
    expect(gateway).not.toHaveProperty('apiKeyHash');
    expect((await post(apiKey)).status).toBe(202);

    const [stored] = await query<{ api_key_hash: string }>('SELECT api_key_hash FROM gateways');
    expect(stored.api_key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.api_key_hash).not.toContain(apiKey);

    const listed = (await technician.get('/api/gateways')).body;
    expect(listed).toEqual([expect.objectContaining({ id: gateway.id, description: 'Galpón' })]);
    expect(JSON.stringify(listed)).not.toContain(apiKey);
  });

  it('are edited, and revoked: the key stops working until it is enabled again', async () => {
    const { gateway, apiKey } = await create();
    const edit = (active: boolean) => technician.put(`/api/gateways/${gateway.id}`, {
      description: 'Molino', supportsOta: true, active,
    });

    const revoked = await edit(false);
    expect(revoked.body.gateway).toMatchObject({ description: 'Molino', supportsOta: true });
    expect(revoked.body.gateway.revokedAt).not.toBeNull();
    expect((await post(apiKey)).status).toBe(401);

    expect((await edit(true)).body.gateway.revokedAt).toBeNull();
    expect((await post(apiKey)).status).toBe(202);
  });

  it('get a new key: the previous one stops working at once', async () => {
    const { gateway, apiKey } = await create();

    const res = await technician.post(`/api/gateways/${gateway.id}/api-key`);

    expect(res.status).toBe(200);
    expect(res.body.apiKey).not.toBe(apiKey);
    expect((await post(apiKey)).status).toBe(401);
    expect((await post(res.body.apiKey)).status).toBe(202);
  });

  it('answer 404 for an unknown gateway, and 400 without a description', async () => {
    expect((await technician.get('/api/gateways/99')).status).toBe(404);
    expect((await technician.post('/api/gateways/99/api-key')).status).toBe(404);
    expect((await technician.post('/api/gateways', { description: ' ' })).status).toBe(400);
  });

  it('are managed only by who has gateways:manage', async () => {
    const viewer = (await loggedIn('viewer', ['viewer'])).client;
    const manager = (await loggedIn('manager', ['manager'])).client;

    expect((await viewer.get('/api/gateways')).status).toBe(403);
    expect((await manager.post('/api/gateways', { description: 'Galpón' })).status).toBe(403);
  });
});
