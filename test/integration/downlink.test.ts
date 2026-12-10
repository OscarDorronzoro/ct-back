import fs from 'node:fs';
import path from 'node:path';
import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import runInOrder from '../../src/shared/utils/runInOrder';
import firmwareService from '../../src/modules/devices/firmware.service';
import { gatewayClient, type ApiClient } from './helpers/api';
import { resetDatabase, query, closeDatabase } from './helpers/database';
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
// A message of the collar heard by the gateway (a new transmission each time)
async function hear(gateway: Gateway, code: number, extra: object = {}) {
  seconds += 1;
  const res = await gateway.send({
    collarId: code,
    type: 'diag',
    integrity: 'ok',
    seq: seconds,
    recordedAt: new Date(Date.now() - 60_000 + seconds * 100).toISOString(),
    ...extra,
  });
  expect(res.status).toBe(202);
  return res.body;
}

const send = async (type: string, code: number, fields: object = {}) => {
  const res = await admin.post('/api/commands', { type, target: { collarIds: [collarIds[code]] }, ...fields });
  expect(res.status).toBe(202);
  return res.body.command;
};

const collarsOf = (commands: { collar: number }[]) => commands.map((c) => c.collar);

describe('gateways that report their queue', () => {
  it('get the commands of every collar they serve, those of the one that transmitted first', async () => {
    await hear(esp8266, 13);
    await send('diag', 13);
    await send('reboot', 12);

    const { commands } = await hear(esp8266, 12, { queueFree: 10 });

    expect(collarsOf(commands)).toEqual([12, 13]);
  });

  it("don't get the commands of a collar another gateway heard last", async () => {
    await hear(esp8266, 13);
    await hear(gateway32, 13);
    await send('diag', 13);

    expect((await hear(esp8266, 12, { queueFree: 10 })).commands).toEqual([]);
    expect(collarsOf((await gateway32.poll(10)).body.commands)).toEqual([13]);
  });

  it('serve a collar heard by both through the one that got it first (not the duplicate)', async () => {
    const transmission = {
      collarId: 12, type: 'diag', integrity: 'ok', seq: 500, recordedAt: new Date().toISOString(),
    };
    await esp8266.send(transmission);
    await gateway32.send(transmission);
    await send('diag', 12);

    expect((await gateway32.poll(10)).body.commands).toEqual([]);
    expect(collarsOf((await esp8266.poll(10)).body.commands)).toEqual([12]);
  });

  it('fill their free queue: a zone takes 5 frames, and waits for room', async () => {
    const { zone } = (await admin.post('/api/zones', {
      name: 'Potrero', zoneTypeId: 2, points: [[-32.97, -61.21], [-32.97, -61.2], [-32.96, -61.2]],
    })).body;
    await hear(esp8266, 12);
    await send('zone', 12, { zone: 0, zoneId: zone.id });
    await send('diag', 12);
    await send('reboot', 12);

    const first = (await esp8266.poll(3)).body.commands;
    const second = (await esp8266.poll(5)).body.commands;

    expect(first.map((c: { type: string }) => c.type)).toEqual(['diag', 'reboot']);
    expect(second.map((c: { type: string }) => c.type)).toEqual(['zone']);
  });

  it('get them in a poll, and the server keeps their free space', async () => {
    await hear(esp8266, 12);
    await send('diag', 12);

    const res = await esp8266.poll(7);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ commands: [expect.objectContaining({ type: 'diag', collar: 12 })], cancel: [] });
    expect(await query('SELECT queue_free FROM gateways WHERE queue_free IS NOT NULL')).toEqual([{ queue_free: 7 }]);
    expect((await esp8266.poll(7)).body.commands).toEqual([]);
  });
});

describe('gateways that do not report their queue', () => {
  it('get only the commands of the collar that transmitted, as before', async () => {
    await hear(esp8266, 13);
    await send('diag', 13);
    await send('reboot', 12);

    expect(collarsOf((await hear(esp8266, 12)).commands)).toEqual([12]);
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

  it('goes only through a gateway that supports it, even if another one serves the collar', async () => {
    // The ESP8266 got it first; the gateway_32 heard it too (a duplicate)
    const transmission = {
      collarId: 12, type: 'diag', integrity: 'ok', seq: 600, recordedAt: new Date().toISOString(),
    };
    await esp8266.send(transmission);
    await gateway32.send(transmission);
    await send('ota', 12, { version: '1.5.0' });

    expect((await esp8266.poll(10)).body.commands).toEqual([]);
    // Nor to the ESP8266 before queueFree
    expect((await hear(esp8266, 12)).commands).toEqual([]);
    expect((await gateway32.poll(10)).body.commands).toEqual([
      expect.objectContaining({ type: 'ota', collar: 12, version: 5 }),
    ]);
  });
});

describe('commands dropped by the gateway', () => {
  it('come back in the next response when its queue was full', async () => {
    await hear(esp8266, 12);
    await send('diag', 12);
    const [handed] = (await esp8266.poll(10)).body.commands;

    const res = await esp8266.results([{ id: handed.id, result: 'queueFull' }]);

    expect(res.body).toEqual({ updated: 0, requeued: 1 });
    expect((await esp8266.poll(10)).body.commands)
      .toEqual([expect.objectContaining({ id: handed.id })]);
  });

  it('end when the gateway can not run them', async () => {
    await hear(esp8266, 12);
    const command = await send('diag', 12);
    const [handed] = (await esp8266.poll(10)).body.commands;

    await esp8266.results([{ id: handed.id, result: 'gatewayUnsupported' }]);

    const detail = (await admin.get(`/api/commands/${command.id}`)).body;
    expect(detail.targets[0]).toMatchObject({ status: 'done', result: 'gatewayUnsupported' });
  });
});
