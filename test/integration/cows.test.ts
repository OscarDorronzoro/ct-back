import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase, query } from './helpers/database';
import { loggedIn } from './helpers/fixtures';
import cowCategoryService from '../../src/modules/livestock/cowCategory.service';

beforeEach(resetDatabase);
afterAll(closeDatabase);

describe('birth date', () => {
  it('keeps the day the user chose, whatever the time zone', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    const created = await client.post('/api/cows', { alias: 'Ángela', sex: 'female', birthDate: '2026-10-29' });
    expect(created.status).toBe(201);
    const { id } = created.body.cow;

    // The same day back, without a time that a browser at UTC-3 would read as the day before
    expect((await client.get(`/api/cows/${id}`)).body.birthDate).toBe('2026-10-29');
    const [row] = await query<{ birth_date: string }>(
      "SELECT to_char(birth_date, 'YYYY-MM-DD') AS birth_date FROM cows WHERE id = $1",
      [id],
    );
    expect(row.birth_date).toBe('2026-10-29');

    const updated = await client.put(`/api/cows/${id}`, { birthDate: '2025-01-31' });
    expect(updated.status).toBe(200);
    expect((await client.get(`/api/cows/${id}`)).body.birthDate).toBe('2025-01-31');
  });

  it('rejects an instant: only a calendar date', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    const res = await client.post('/api/cows', { alias: 'Ángela', birthDate: '2026-10-29T03:00:00Z' });
    expect(res.status).toBe(400);
  });

  it('counts the age from that day for the category', async () => {
    const { client } = await loggedIn('ana', ['manager']);
    const { id } = (await client.post('/api/cows', {
      alias: 'Ángela', sex: 'female', birthDate: '2025-10-29',
    })).body.cow;

    // A day before turning 12 months: still a calf
    await cowCategoryService.applyRulesToAll(new Date('2026-10-28T12:00:00'));
    expect((await client.get(`/api/cows/${id}`)).body.category.name).toBe('Ternera');

    await cowCategoryService.applyRulesToAll(new Date('2026-10-29T12:00:00'));
    expect((await client.get(`/api/cows/${id}`)).body.category.name).toBe('Vaquillona');
  });
});

describe('collar of a cow, from the collar', () => {
  it('assigns it, moves it to another cow and takes it off', async () => {
    const { client } = await loggedIn('tito', ['technician']);
    const { client: manager } = await loggedIn('ana', ['manager']);
    const { collar } = (await client.post('/api/collars', { code: 12 })).body;
    const other = (await client.post('/api/collars', { code: 13 })).body.collar;
    const aurora = (await manager.post('/api/cows', { alias: 'Aurora' })).body.cow;
    const bruma = (await manager.post('/api/cows', { alias: 'Bruma', currentCollarId: other.id })).body.cow;
    const collarOf = async (cowId: number) => (await client.get(`/api/cows/${cowId}`)).body.collar?.code ?? null;

    const assigned = await client.put(`/api/collars/${collar.id}/cow`, { cowId: aurora.id });
    expect(assigned.status).toBe(200);
    expect(assigned.body.cow).toMatchObject({ id: aurora.id, alias: 'Aurora' });
    expect((await client.get(`/api/collars/${collar.id}`)).body.cow).toMatchObject({ id: aurora.id });
    expect(await collarOf(aurora.id)).toBe(12);

    // Bruma gets it: Aurora loses it, and Bruma her own
    await client.put(`/api/collars/${collar.id}/cow`, { cowId: bruma.id });
    expect(await collarOf(aurora.id)).toBeNull();
    expect(await collarOf(bruma.id)).toBe(12);
    expect((await client.get(`/api/collars/${other.id}`)).body.cow).toBeNull();

    const removed = await client.put(`/api/collars/${collar.id}/cow`, { cowId: null });
    expect(removed.body.cow).toBeNull();
    expect(await collarOf(bruma.id)).toBeNull();
    expect((await client.get(`/api/collars/${collar.id}`)).body.cow).toBeNull();

    // The history of the collar keeps both
    const history = await query('SELECT cow_id FROM cow_collar_assignments WHERE collar_id = $1 ORDER BY id', [collar.id]);
    expect(history.map((h) => h.cow_id)).toEqual([aurora.id, bruma.id]);
  });

  it('needs the permission to change the collar of a cow, and existing collar and cow', async () => {
    const { client } = await loggedIn('tito', ['technician']);
    const { client: viewer } = await loggedIn('vera', ['viewer']);
    const { collar } = (await client.post('/api/collars', { code: 12 })).body;

    expect((await viewer.put(`/api/collars/${collar.id}/cow`, { cowId: null })).status).toBe(403);
    expect((await client.put(`/api/collars/${collar.id}/cow`, { cowId: 999 })).status).toBe(404);
    expect((await client.put('/api/collars/999/cow', { cowId: null })).status).toBe(404);
    expect((await client.put(`/api/collars/${collar.id}/cow`, {})).status).toBe(400);
  });
});

describe('cows', () => {
  it('lists the cows, and deleting one takes its collar off', async () => {
    const { client } = await loggedIn('ana', ['admin']);
    const { collar } = (await client.post('/api/collars', { code: 12 })).body;
    const { cow } = (await client.post('/api/cows', { alias: 'Aurora', currentCollarId: collar.id })).body;
    await client.post('/api/cows', { alias: 'Bruma' });

    const list = (await client.get('/api/cows')).body;
    expect(list.map((c: { alias: string }) => c.alias).sort()).toEqual(['Aurora', 'Bruma']);

    expect((await client.delete(`/api/cows/${cow.id}`)).status).toBe(204);
    expect((await client.get(`/api/cows/${cow.id}`)).status).toBe(404);
    expect((await client.get('/api/cows')).body).toHaveLength(1);
    // The collar is free for another cow
    expect((await client.get(`/api/collars/${collar.id}`)).body.cow).toBeNull();
    const [assignment] = await query<{ date_to: Date | null }>('SELECT date_to FROM cow_collar_assignments');
    expect(assignment.date_to).not.toBeNull();
    expect((await client.delete(`/api/cows/${cow.id}`)).status).toBe(404);
    expect((await client.put(`/api/cows/${cow.id}`, { alias: 'Otra' })).status).toBe(404);
  });
});

describe('groups', () => {
  it('creates, reads, renames and deletes a group, and its cows leave it', async () => {
    const { client } = await loggedIn('ana', ['manager']);

    const created = await client.post('/api/groups', { name: 'Tambo', description: 'Ordeñe' });
    expect(created.status).toBe(201);
    const { group } = created.body;
    const { cow } = (await client.post('/api/cows', { alias: 'Aurora', groupIds: [group.id] })).body;

    expect((await client.get(`/api/groups/${group.id}`)).body).toMatchObject({ name: 'Tambo', description: 'Ordeñe' });
    expect((await client.get('/api/groups')).body).toHaveLength(1);

    const renamed = await client.put(`/api/groups/${group.id}`, { name: 'Tambo 2' });
    expect(renamed.body.group).toMatchObject({ name: 'Tambo 2', description: 'Ordeñe' });

    expect((await client.delete(`/api/groups/${group.id}`)).status).toBe(204);
    expect((await client.get(`/api/groups/${group.id}`)).status).toBe(404);
    expect((await client.get(`/api/cows/${cow.id}`)).body.groups).toEqual([]);

    expect((await client.put(`/api/groups/${group.id}`, { name: 'X' })).status).toBe(404);
    expect((await client.delete(`/api/groups/${group.id}`)).status).toBe(404);
  });

  it('lets only who edits cows change the groups', async () => {
    const { client } = await loggedIn('tito', ['technician']);

    expect((await client.get('/api/groups')).status).toBe(200);
    expect((await client.post('/api/groups', { name: 'Tambo' })).status).toBe(403);
  });
});
