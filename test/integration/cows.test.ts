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
