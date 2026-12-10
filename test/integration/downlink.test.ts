import fs from 'node:fs';
import path from 'node:path';
import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import runInOrder from '../../src/shared/utils/runInOrder';
import firmwareService from '../../src/modules/devices/firmware.service';
import { gatewayClient, type ApiClient } from './helpers/api';
import {
  resetDatabase, query, closeDatabase, settleReceptions,
} from './helpers/database';
import { createGateway, loggedIn } from './helpers/fixtures';

afterAll(closeDatabase);

// Two gateways, as in the field: the ESP8266, without OTA, and the gateway_32, with it
type Gateway = ReturnType<typeof gatewayClient>;
let esp8266: Gateway;
let gateway32: Gateway;
let admin: ApiClient;
let adminId: number;
const collarIds: Record<number, number> = {};

beforeEach(async () => {
  await resetDatabase();
  const root = process.env.FIRMWARE_ROOT as string;
  fs.readdirSync(root).forEach((name) => fs.unlinkSync(path.join(root, name)));

  const logged = await loggedIn('admin', ['admin']);
  admin = logged.client;
  adminId = logged.user.id;
  esp8266 = gatewayClient(await createGateway());
  gateway32 = gatewayClient(await createGateway({ supportsOta: true }));

  await runInOrder([12, 13], async (code: number) => {
    collarIds[code] = (await admin.post('/api/collars', { code })).body.collar.id;
  });
});

let seconds = 0;
// A message of the collar heard by the gateway (a new transmission each time), with its signal
async function hear(gateway: Gateway, code: number, extra: object = {}) {
  seconds += 1;
  const res = await gateway.send({
    collarId: code,
    type: 'diag',
    integrity: 'ok',
    seq: seconds,
    recordedAt: new Date(Date.now() - 60_000 + seconds * 100).toISOString(),
    snr: 0,
    queueFree: 16,
    ...extra,
  });
  expect(res.status).toBe(202);
  return res.body;
}

// The same transmission heard by several gateways, each with its signal (snr)
async function heardBy(code: number, snrs: [Gateway, number][]) {
  seconds += 1;
  const transmission = {
    collarId: code, type: 'diag', integrity: 'ok', seq: seconds, recordedAt: new Date().toISOString(),
  };
  await runInOrder(snrs, ([gateway, snr]) => gateway.send({ ...transmission, snr }));
}

const send = async (type: string, code: number, fields: object = {}) => {
  const res = await admin.post('/api/commands', { type, target: { collarIds: [collarIds[code]] }, ...fields });
  expect(res.status).toBe(202);
  return res.body.command;
};

// After the wait the response asked for
const poll = async (gateway: Gateway, queueFree = 16) => {
  await settleReceptions();
  return (await gateway.poll(queueFree)).body;
};

const collarsOf = (commands: { collar: number }[]) => commands.map((c) => c.collar);

describe('response to a message', () => {
  it('asks the gateway to poll when the collar has commands, instead of sending them', async () => {
    await send('diag', 12);

    expect(await hear(esp8266, 12)).toMatchObject({ commands: [], cancel: [], pollAfter: 30 });
    expect((await hear(esp8266, 13)).pollAfter).toBeNull();
  });

  it('does not ask a gateway without OTA to poll for an OTA', async () => {
    await firmwareService.create(
      {
        code: 5, version: '1.5.0', boardVersion: 1, notes: null,
      } as never,
      { buffer: Buffer.from([0xe9, 1, 2, 3]) } as never,
      adminId,
    );
    await send('ota', 12, { version: '1.5.0' });

    expect((await hear(esp8266, 12)).pollAfter).toBeNull();
    expect((await hear(gateway32, 12)).pollAfter).toBe(30);
  });

  it('carries the commands canceled after the gateway queued them', async () => {
    await hear(esp8266, 12);
    const command = await send('diag', 12);
    const [handed] = (await poll(esp8266)).commands;

    await admin.post(`/api/commands/${command.id}/cancel`);

    expect((await hear(esp8266, 13)).cancel).toEqual([handed.id]);
    expect((await esp8266.poll(16)).body.cancel).toEqual([handed.id]);
  });
});

describe('poll', () => {
  it('waits until the other gateways had time to post the transmission', async () => {
    await send('diag', 12);
    await hear(esp8266, 12);

    expect((await esp8266.poll(16)).body.commands).toEqual([]);
    expect(collarsOf((await poll(esp8266)).commands)).toEqual([12]);
  });

  it('hands the commands to the gateway that hears the collar best', async () => {
    await heardBy(12, [[esp8266, -10], [gateway32, 5]]);
    await send('diag', 12);

    expect((await poll(esp8266)).commands).toEqual([]);
    expect(collarsOf((await poll(gateway32)).commands)).toEqual([12]);
  });

  it('hands each gateway the commands of every collar it serves, and only those', async () => {
    await heardBy(12, [[esp8266, 5], [gateway32, -10]]);
    await heardBy(13, [[esp8266, -10], [gateway32, 5]]);
    await send('diag', 12);
    await send('reboot', 13);

    expect((await poll(esp8266)).commands).toEqual([
      expect.objectContaining({ collar: 12, type: 'diag' }),
    ]);
    expect((await poll(gateway32)).commands).toEqual([
      expect.objectContaining({ collar: 13, type: 'reboot' }),
    ]);
  });

  it('averages the signal of the last hour', async () => {
    await heardBy(12, [[esp8266, 5], [gateway32, 0]]);
    await heardBy(12, [[esp8266, -15], [gateway32, 0]]);
    await send('diag', 12);

    expect(collarsOf((await poll(gateway32)).commands)).toEqual([12]);
  });

  it('keeps a collar with the gateway that served it while the other is about as good', async () => {
    await heardBy(12, [[esp8266, 0], [gateway32, -5]]);
    await send('diag', 12);
    expect(collarsOf((await poll(esp8266)).commands)).toEqual([12]);

    // Now the gateway_32 hears it a little better on average
    await heardBy(12, [[esp8266, 0], [gateway32, 6]]);
    await send('reboot', 12);

    expect((await poll(gateway32)).commands).toEqual([]);
    expect(collarsOf((await poll(esp8266)).commands)).toEqual([12]);
  });

  it('hands nothing for a collar not heard in the last hour', async () => {
    await hear(esp8266, 12, { recordedAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
    await send('diag', 12);

    expect((await poll(esp8266)).commands).toEqual([]);
  });

  it('fills the free queue: a zone takes 5 frames, and waits for room', async () => {
    const { zone } = (await admin.post('/api/zones', {
      name: 'Potrero', zoneTypeId: 2, points: [[-32.97, -61.21], [-32.97, -61.2], [-32.96, -61.2]],
    })).body;
    await hear(esp8266, 12);
    await send('zone', 12, { zone: 0, zoneId: zone.id });
    await send('diag', 12);
    await send('reboot', 12);

    const first = (await poll(esp8266, 3)).commands;
    const second = (await poll(esp8266, 5)).commands;

    expect(first.map((c: { type: string }) => c.type)).toEqual(['diag', 'reboot']);
    expect(second.map((c: { type: string }) => c.type)).toEqual(['zone']);
  });

  it('keeps the free space of the gateway queue', async () => {
    await hear(esp8266, 12, { queueFree: 9 });
    expect(await query('SELECT queue_free FROM gateways WHERE queue_free IS NOT NULL')).toEqual([{ queue_free: 9 }]);

    const res = await esp8266.poll(7);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ commands: [], cancel: [] });
    expect(await query('SELECT queue_free FROM gateways WHERE queue_free IS NOT NULL')).toEqual([{ queue_free: 7 }]);
  });
});

describe('join', () => {
  it('sends the code in the response, through the gateway that heard the join', async () => {
    const res = await esp8266.send({
      collarId: 0, type: 'join', integrity: 'ok', mac: 'a1b2c3d4e5f6', recordedAt: new Date().toISOString(),
    });

    expect(res.body.commands).toEqual([expect.objectContaining({ type: 'assignCode', mac: 'a1b2c3d4e5f6' })]);
    expect((await poll(esp8266)).commands).toEqual([]);
  });
});

describe('OTA', () => {
  beforeEach(async () => {
    await firmwareService.create(
      {
        code: 5, version: '1.5.0', boardVersion: 1, notes: null,
      } as never,
      { buffer: Buffer.from([0xe9, 1, 2, 3]) } as never,
      adminId,
    );
  });

  it('goes through the gateway that supports it, even if another one hears the collar better', async () => {
    await heardBy(12, [[esp8266, 5], [gateway32, -10]]);
    await send('ota', 12, { version: '1.5.0' });
    await send('diag', 12);

    expect((await poll(esp8266)).commands).toEqual([expect.objectContaining({ type: 'diag' })]);
    expect((await poll(gateway32)).commands).toEqual([
      expect.objectContaining({ type: 'ota', collar: 12, version: 5 }),
    ]);
  });
});

describe('commands dropped by the gateway', () => {
  it('come back in the next poll when its queue was full', async () => {
    await hear(esp8266, 12);
    await send('diag', 12);
    const [handed] = (await poll(esp8266)).commands;

    const res = await esp8266.results([{ id: handed.id, result: 'queueFull' }]);

    expect(res.body).toEqual({ updated: 0, requeued: 1 });
    expect((await poll(esp8266)).commands).toEqual([expect.objectContaining({ id: handed.id })]);
  });

  it('end when the gateway can not run them', async () => {
    await hear(esp8266, 12);
    const command = await send('diag', 12);
    const [handed] = (await poll(esp8266)).commands;

    await esp8266.results([{ id: handed.id, result: 'gatewayUnsupported' }]);

    const detail = (await admin.get(`/api/commands/${command.id}`)).body;
    expect(detail.targets[0]).toMatchObject({ status: 'done', result: 'gatewayUnsupported' });
  });
});

describe('commands of a collar the gateway stopped hearing', () => {
  const espId = async () => (await query<{ id: number }>('SELECT id FROM gateways WHERE NOT supports_ota'))[0].id;

  // The ESP8266 got the command, and half an hour later it no longer hears the collar
  async function handedAndLost() {
    await heardBy(12, [[esp8266, 5], [gateway32, -10]]);
    await send('diag', 12);
    const [handed] = (await poll(esp8266)).commands;

    await query("UPDATE command_targets SET delivered_at = delivered_at - interval '31 minutes'");
    await query(
      "UPDATE raw_rf_messages SET recorded_at = recorded_at - interval '40 minutes' WHERE gateway_id = $1",
      [await espId()],
    );
    return handed;
  }

  it('go to another gateway that hears it, and the first one is told to drop them', async () => {
    const handed = await handedAndLost();
    await heardBy(12, [[gateway32, -10]]);

    expect((await poll(gateway32)).commands).toEqual([expect.objectContaining({ id: handed.id })]);
    expect((await hear(esp8266, 13)).cancel).toEqual([handed.id]);

    // It confirms it dropped them: no longer in its cancel list, and still in the other gateway
    expect((await esp8266.results([{ id: handed.id, result: 'canceled' }])).body)
      .toEqual({ updated: 0, requeued: 0 });
    expect((await esp8266.poll(16)).body.cancel).toEqual([]);
    expect(await query('SELECT status, result FROM command_targets')).toEqual([{ status: 'delivered', result: null }]);
  });

  it('ignore the result reported by the gateway they were moved from', async () => {
    const handed = await handedAndLost();
    await heardBy(12, [[gateway32, -10]]);
    await poll(gateway32);

    await esp8266.results([{ id: handed.id, result: 'ok' }]);
    expect(await query('SELECT status FROM command_targets')).toEqual([{ status: 'delivered' }]);

    await gateway32.results([{ id: handed.id, result: 'ok' }]);
    expect(await query('SELECT status, result FROM command_targets')).toEqual([{ status: 'done', result: 'ok' }]);
  });

  it('stay with the gateway while it still hears the collar', async () => {
    await heardBy(12, [[esp8266, 5], [gateway32, -10]]);
    await send('diag', 12);
    await poll(esp8266);
    await query("UPDATE command_targets SET delivered_at = delivered_at - interval '31 minutes'");

    await heardBy(12, [[esp8266, 5], [gateway32, 6]]);

    expect((await poll(gateway32)).commands).toEqual([]);
  });

  it('come back when the gateway reports it stopped hearing the collar', async () => {
    await hear(esp8266, 12);
    await send('diag', 12);
    const [handed] = (await poll(esp8266)).commands;

    const res = await esp8266.results([{ id: handed.id, result: 'collarNotHeard' }]);

    expect(res.body).toEqual({ updated: 0, requeued: 1 });
    expect((await poll(esp8266)).commands).toEqual([expect.objectContaining({ id: handed.id })]);
  });
});
