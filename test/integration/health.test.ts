import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import { resetDatabase, closeDatabase } from './helpers/database';
import { loggedIn } from './helpers/fixtures';
import type { ApiClient } from './helpers/api';

beforeEach(resetDatabase);
afterAll(closeDatabase);

const DAY_MS = 24 * 3600 * 1000;

interface Product { id: number; name: string; type: string; active: boolean }

// The products are reference data, kept between tests: the ones a test creates get their own name
let productCount = 0;
const uniqueName = (name: string) => {
  productCount += 1;
  return `${name} ${Date.now()}-${productCount}`;
};

async function product(client: ApiClient, name: string): Promise<Product> {
  const products: Product[] = (await client.get('/api/health/products')).body;
  const found = products.find((p) => p.name === name);
  if (!found) {
    throw new Error(`No product ${name}`);
  }
  return found;
}

// 'YYYY-MM-DD' of some months ago
const monthsAgo = (months: number) => {
  const date = new Date();
  date.setMonth(date.getMonth() - months);
  return date.toISOString().slice(0, 10);
};

async function setup() {
  const { client: vet } = await loggedIn('vera', ['veterinarian']);
  const { client: manager } = await loggedIn('ana', ['manager']);
  const { cow } = (await manager.post('/api/cows', { alias: 'Aurora', sex: 'female' })).body;
  const bull = (await manager.post('/api/cows', {
    alias: 'Toro', sex: 'male', birthDate: monthsAgo(18),
  })).body.cow;
  return {
    vet, manager, cow, bull,
  };
}

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

describe('clinical history', () => {
  it('records a vaccination with its withdrawal and booster, and shows them in the summary', async () => {
    const { vet, cow } = await setup();
    // 21 days of meat withdrawal
    const vaccine = await product(vet, 'Vacuna antiaftosa');
    const nextDoseOn = new Date(Date.now() + 30 * DAY_MS).toISOString().slice(0, 10);

    const res = await vet.post(`/api/health/cows/${cow.id}/events`, {
      type: 'vaccination', occurredAt: daysAgo(1), productId: vaccine.id, dose: '2 ml', nextDoseOn,
    });
    const { event } = res.body;

    expect(res.status).toBe(201);
    expect(event).toMatchObject({
      type: 'vaccination',
      recordedBy: { username: 'vera' },
      voided: null,
      details: { product: { id: vaccine.id }, dose: '2 ml', nextDoseOn },
    });
    // From the day of the vaccination
    const meatUntil = new Date(event.details.meatWithdrawalUntil).getTime();
    expect(meatUntil - new Date(event.occurredAt).getTime()).toBe(21 * DAY_MS);
    expect(event.details.milkWithdrawalUntil).toBeNull();

    const history = (await vet.get(`/api/health/cows/${cow.id}`)).body;
    expect(history.events).toHaveLength(1);
    expect(history.summary.withdrawal.meatUntil).toBe(event.details.meatWithdrawalUntil);
    expect(history.summary.nextDoses).toEqual([
      expect.objectContaining({ dueOn: nextDoseOn, overdue: false, eventId: event.id }),
    ]);
  });

  it('counts the withdrawal of a treatment from its last day', async () => {
    const { vet, cow } = await setup();
    // 14 days of meat, 2 of milk
    const drug = await product(vet, 'Penicilina G procaínica');

    const res = await vet.post(`/api/health/cows/${cow.id}/events`, {
      type: 'treatment', occurredAt: daysAgo(0), productId: drug.id, durationDays: 3,
    });

    expect(res.status).toBe(201);
    const { details, occurredAt } = res.body.event;
    const start = new Date(occurredAt).getTime();
    expect(new Date(details.meatWithdrawalUntil).getTime() - start).toBe((2 + 14) * DAY_MS);
    expect(new Date(details.milkWithdrawalUntil).getTime() - start).toBe((2 + 2) * DAY_MS);
  });

  it('takes the last weight, and an examination without product', async () => {
    const { vet, cow } = await setup();

    await vet.post(`/api/health/cows/${cow.id}/events`, { type: 'weighing', occurredAt: daysAgo(10), weightKg: 310 });
    await vet.post(`/api/health/cows/${cow.id}/events`, { type: 'weighing', occurredAt: daysAgo(2), weightKg: 325.5 });
    const exam = await vet.post(`/api/health/cows/${cow.id}/events`, {
      type: 'examination', occurredAt: daysAgo(1), temperature: 39.2, bodyCondition: 3.25,
    });

    expect(exam.status).toBe(201);
    const { summary, events } = (await vet.get(`/api/health/cows/${cow.id}`)).body;
    expect(summary.lastWeight).toMatchObject({ kg: 325.5 });
    // Most recent first
    expect(events.map((e: { type: string }) => e.type)).toEqual(['examination', 'weighing', 'weighing']);
  });

  it('rejects a product of another kind, an inactive one and one that does not exist', async () => {
    const { vet, cow } = await setup();
    const drug = await product(vet, 'Flunixin meglumina');
    const retired = (await vet.post('/api/health/products', {
      name: uniqueName('Vacuna vieja'), type: 'vaccine',
    })).body.product;
    await vet.put(`/api/health/products/${retired.id}`, { active: false });
    const vaccinate = (productId: number) => vet.post(`/api/health/cows/${cow.id}/events`, {
      type: 'vaccination', occurredAt: daysAgo(0), productId,
    });

    expect((await vaccinate(drug.id)).body.error).toBe('PRODUCT_TYPE_MISMATCH');
    expect((await vaccinate(retired.id)).body.error).toBe('PRODUCT_INACTIVE');
    expect((await vaccinate(999_999)).status).toBe(404);
  });

  it('rejects an event in the future, of a cow that does not exist, and to who cannot write it', async () => {
    const { vet, manager, cow } = await setup();
    const weighing = { type: 'weighing', weightKg: 300 };

    const future = await vet.post(`/api/health/cows/${cow.id}/events`, {
      ...weighing, occurredAt: new Date(Date.now() + DAY_MS).toISOString(),
    });
    expect(future.status).toBe(400);
    expect((await vet.post('/api/health/cows/999/events', { ...weighing, occurredAt: daysAgo(0) })).status)
      .toBe(404);
    // The manager reads the history but doesn't record events
    expect((await manager.post(`/api/health/cows/${cow.id}/events`, { ...weighing, occurredAt: daysAgo(0) }))
      .status).toBe(403);
    expect((await manager.get(`/api/health/cows/${cow.id}`)).status).toBe(200);
  });

  it('voids an event with the reason: it stays in the history, but its withdrawal stops counting', async () => {
    const { vet, cow } = await setup();
    const vaccine = await product(vet, 'Vacuna antiaftosa');
    const { event } = (await vet.post(`/api/health/cows/${cow.id}/events`, {
      type: 'vaccination', occurredAt: daysAgo(0), productId: vaccine.id,
    })).body;

    const voided = await vet.post(`/api/health/events/${event.id}/void`, { reason: 'Era otra vaca' });

    expect(voided.status).toBe(200);
    expect(voided.body.event.voided).toMatchObject({ reason: 'Era otra vaca', by: { username: 'vera' } });
    const { summary, events } = (await vet.get(`/api/health/cows/${cow.id}`)).body;
    expect(events).toHaveLength(1);
    expect(summary.withdrawal.meatUntil).toBeNull();

    expect((await vet.post(`/api/health/events/${event.id}/void`, { reason: 'Otra vez' })).status).toBe(409);
    expect((await vet.post(`/api/health/events/${event.id}/void`, { reason: ' ' })).status).toBe(400);
    expect((await vet.post('/api/health/events/999/void', { reason: 'No existe' })).status).toBe(404);
  });
});

describe('castration', () => {
  it('moves a male to the steer track, only once, and back when it is voided', async () => {
    const { vet, manager, bull } = await setup();
    const category = async () => (await manager.get(`/api/cows/${bull.id}`)).body.category?.name;

    const castration = await vet.post(`/api/health/cows/${bull.id}/events`, {
      type: 'castration', occurredAt: daysAgo(1), method: 'band',
    });

    expect(castration.status).toBe(201);
    // 18 months old: the young step of the steer track
    expect(await category()).toBe('Novillito');

    const again = await vet.post(`/api/health/cows/${bull.id}/events`, { type: 'castration', occurredAt: daysAgo(0) });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('ALREADY_CASTRATED');

    await vet.post(`/api/health/events/${castration.body.event.id}/void`, { reason: 'No se hizo' });
    // Back to the entire track, at the same step
    expect(await category()).toBe('Torito');
  });

  it('is only for males', async () => {
    const { vet, cow } = await setup();

    const res = await vet.post(`/api/health/cows/${cow.id}/events`, { type: 'castration', occurredAt: daysAgo(0) });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('CASTRATION_REQUIRES_MALE');
  });
});

describe('products', () => {
  it('creates, lists, edits and retires a product, with unique names', async () => {
    const { vet, manager } = await setup();
    const name = uniqueName('Vacuna nueva');

    const created = await vet.post('/api/health/products', { name: `  ${name} `, type: 'vaccine', meatWithdrawalDays: 10 });
    expect(created.status).toBe(201);
    expect(created.body.product).toMatchObject({
      name, type: 'vaccine', meatWithdrawalDays: 10, milkWithdrawalDays: 0, active: true,
    });
    const { id } = created.body.product;

    expect((await vet.post('/api/health/products', { name, type: 'drug' })).status).toBe(409);
    expect((await vet.get(`/api/health/products/${id}`)).body.name).toBe(name);

    const edited = await vet.put(`/api/health/products/${id}`, { milkWithdrawalDays: 3, active: false });
    expect(edited.body.product).toMatchObject({ milkWithdrawalDays: 3, active: false });
    const active: Product[] = (await vet.get('/api/health/products?active=true')).body;
    expect(active.map((p) => p.id)).not.toContain(id);
    const all: Product[] = (await vet.get('/api/health/products')).body;
    expect(all.map((p) => p.id)).toContain(id);

    const other = (await vet.post('/api/health/products', { name: uniqueName('Otra'), type: 'drug' })).body.product;
    expect((await vet.put(`/api/health/products/${other.id}`, { name })).status).toBe(409);
    expect((await vet.put('/api/health/products/999999', { active: true })).status).toBe(404);
    expect((await vet.get('/api/health/products/999999')).status).toBe(404);
    expect((await manager.post('/api/health/products', { name: uniqueName('X'), type: 'drug' })).status).toBe(403);
  });
});
