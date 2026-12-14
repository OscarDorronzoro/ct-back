import fs from 'node:fs';
import path from 'node:path';
import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import runInOrder from '../../src/shared/utils/runInOrder';
import rawRfMessageService from '../../src/modules/telemetry/rawRfMessage.service';
import firmwareService from '../../src/modules/devices/firmware.service';
import { gatewayClient, type ApiClient } from './helpers/api';
import {
  resetDatabase, query, closeDatabase, settleReceptions,
} from './helpers/database';
import { createGateway, loggedIn } from './helpers/fixtures';

afterAll(closeDatabase);

// Two collars: one still with the prototype board (never reported it), and one that will report
// the v10C board (2)
const PROTOTYPE = 12;
const V10C = 13;

// An ESP image starts with 0xE9; the second byte tells the binaries apart
const binary = (marker: number) => ({ buffer: Buffer.from([0xe9, marker, 2, 3]) });

let admin: ApiClient;
let adminId: number;
let gateway: ReturnType<typeof gatewayClient>;
const collarIds: Record<number, number> = {};

// The binaries of the previous test (FIRMWARE_ROOT is a temporary folder of the tests)
function emptyFirmwareFolder() {
  const root = process.env.FIRMWARE_ROOT as string;
  fs.readdirSync(root).forEach((name) => fs.unlinkSync(path.join(root, name)));
}

beforeEach(async () => {
  await resetDatabase();
  emptyFirmwareFolder();

  const logged = await loggedIn('admin', ['admin']);
  admin = logged.client;
  adminId = logged.user.id;
  gateway = gatewayClient(await createGateway({ supportsOta: true }));

  await runInOrder([PROTOTYPE, V10C], async (code: number) => {
    collarIds[code] = (await admin.post('/api/collars', { code })).body.collar.id;
  });
});

const message = (code: number, values: object) => ({
  collarId: code, integrity: 'ok', recordedAt: new Date().toISOString(), ...values,
});

// What a collar sends, processed
async function receive(code: number, values: object) {
  const res = await gateway.send(message(code, values));
  expect(res.status).toBe(202);
  await rawRfMessageService.processPendingMessages();
}

// The commands the gateway gets when it polls (after the wait its responses ask for)
async function poll() {
  await settleReceptions();
  return (await gateway.poll(16)).body.commands;
}

const collar = async (code: number) => (await admin.get(`/api/collars/${collarIds[code]}`)).body;

const upload = (values: object, file?: object) => firmwareService.create(
  { notes: null, ...values } as never,
  file as never,
  adminId,
);

describe('board and firmware of the collar', () => {
  it('keeps the code reported on boot, and learns its version when the firmware is uploaded', async () => {
    await receive(PROTOTYPE, { type: 'boot', fw: 7 });

    expect(await collar(PROTOTYPE)).toMatchObject({
      firmwareCode: 7, boardVersion: null, firmwareVersion: null,
    });

    await upload({ code: 7, version: '1.4.2', boardVersion: 1 }, binary(1));

    expect(await collar(PROTOTYPE)).toMatchObject({ firmwareCode: 7, firmwareVersion: '1.4.2' });
  });

  it('takes the version of the firmware of its own board', async () => {
    await upload({ code: 3, version: '1.0.0', boardVersion: 1 }, binary(1));
    await upload({ code: 3, version: '2.0.0', boardVersion: 2 }, binary(2));

    await receive(V10C, { type: 'boot', fw: 3, boardVersion: 2 });
    await receive(PROTOTYPE, { type: 'boot', fw: 3 });

    expect(await collar(V10C)).toMatchObject({ boardVersion: 2, firmwareCode: 3, firmwareVersion: '2.0.0' });
    expect(await collar(PROTOTYPE)).toMatchObject({ boardVersion: null, firmwareCode: 3, firmwareVersion: '1.0.0' });
  });

  it('keeps the board when a boot does not report it', async () => {
    await receive(V10C, { type: 'boot', fw: 4, boardVersion: 2 });
    await receive(V10C, { type: 'boot', fw: 5 });

    expect(await collar(V10C)).toMatchObject({ boardVersion: 2, firmwareCode: 5 });
  });

  it('documents a firmware without its binary, and gives the version to its collars', async () => {
    await receive(PROTOTYPE, { type: 'boot', fw: 2 });

    const firmware = await upload({ code: 2, version: '0.9.0', boardVersion: 1 });

    expect(firmware).toMatchObject({ filename: null, size: null });
    expect(await collar(PROTOTYPE)).toMatchObject({ firmwareVersion: '0.9.0' });
  });

  it('refuses the same code or version twice for a board, but not for another one', async () => {
    await upload({ code: 3, version: '1.0.0', boardVersion: 1 });

    await expect(upload({ code: 3, version: '1.0.1', boardVersion: 1 })).rejects.toMatchObject({ code: 'FIRMWARE_CODE_IN_USE' });
    await expect(upload({ code: 4, version: '1.0.0', boardVersion: 1 })).rejects.toMatchObject({ code: 'FIRMWARE_VERSION_IN_USE' });
    await expect(upload({ code: 3, version: '1.0.0', boardVersion: 2 })).resolves.toBeTruthy();
  });
});

describe('firmwares through the API', () => {
  it('are uploaded with their binary, read, left without it and deleted', async () => {
    const created = await admin.upload('post', '/api/firmwares', {
      code: 3, version: '1.2.0', boardVersion: 2,
    }, { name: 'collar.bin', ...binary(1) });

    expect(created.status).toBe(201);
    const { firmware } = created.body;
    // The binary named by board, code and version
    expect(firmware).toMatchObject({
      code: 3, version: '1.2.0', boardVersion: 2, size: 4, filename: 'fw_b2_3_1.2.0.bin',
    });
    expect((await admin.get(`/api/firmwares/${firmware.id}`)).body).toMatchObject({ id: firmware.id });

    const withoutBinary = await admin.delete(`/api/firmwares/${firmware.id}/file`);
    expect(withoutBinary.body.firmware).toMatchObject({ filename: null, size: null });
    const binaryAgain = await admin.upload('put', `/api/firmwares/${firmware.id}/file`, {}, { name: 'collar.bin', ...binary(2) });
    expect(binaryAgain.body.firmware).toMatchObject({ size: 4 });

    expect((await admin.delete(`/api/firmwares/${firmware.id}`)).status).toBe(204);
    expect((await admin.get(`/api/firmwares/${firmware.id}`)).status).toBe(404);
    expect((await admin.delete(`/api/firmwares/${firmware.id}`)).status).toBe(404);
  });

  it('rejects a file that is not an ESP image, and who cannot manage firmwares', async () => {
    const { client: manager } = await loggedIn('ana', ['manager']);
    const notFirmware = { name: 'notes.txt', buffer: Buffer.from('hola') };

    const res = await admin.upload('post', '/api/firmwares', { code: 3, version: '1.0.0', boardVersion: 1 }, notFirmware);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_FIRMWARE');
    expect((await manager.upload('post', '/api/firmwares', { code: 3, version: '1.0.0', boardVersion: 1 })).status).toBe(403);
    expect((await manager.get('/api/firmwares')).status).toBe(200);
  });
});

describe('binary of a firmware', () => {
  it('is uploaded later, and removed keeping the firmware', async () => {
    const firmware = await upload({ code: 3, version: '1.0.0', boardVersion: 1 });

    const withBinary = await firmwareService.uploadBinary(firmware.id, binary(1) as never);
    expect(withBinary).toMatchObject({ size: 4, filename: 'fw_b1_3_1.0.0.bin' });
    await expect(firmwareService.uploadBinary(firmware.id, binary(1) as never))
      .rejects.toMatchObject({ code: 'FIRMWARE_HAS_BINARY' });

    const removed = await firmwareService.removeBinary(firmware.id);
    expect(removed).toMatchObject({ filename: null, size: null, md5: null });
    expect((await admin.get('/api/firmwares')).body).toHaveLength(1);
  });

  it("can't be removed while an OTA is installing it", async () => {
    const firmware = await upload({ code: 3, version: '1.0.0', boardVersion: 1 }, binary(1));
    await admin.post('/api/commands', { type: 'ota', target: { collarIds: [collarIds[PROTOTYPE]] }, version: '1.0.0' });

    await expect(firmwareService.removeBinary(firmware.id)).rejects.toMatchObject({ code: 'FIRMWARE_IN_USE' });
  });

  it('is served to the gateway for the board it asks for (the prototype if it does not say)', async () => {
    await upload({ code: 3, version: '1.0.0', boardVersion: 1 }, binary(1));
    await upload({ code: 3, version: '2.0.0', boardVersion: 2 }, binary(2));
    await upload({ code: 4, version: '2.1.0', boardVersion: 2 });

    const v10c = await gateway.get('/api/rf/firmwares/3?boardVersion=2');
    const old = await gateway.get('/api/rf/firmwares/3');

    expect(v10c.status).toBe(200);
    expect(v10c.headers).toMatchObject({ 'x-firmware-board': '2', 'x-firmware-version': '2.0.0', 'content-length': '4' });
    expect(old.headers).toMatchObject({ 'x-firmware-board': '1', 'x-firmware-version': '1.0.0' });
    // Documented only: nothing to download
    expect((await gateway.get('/api/rf/firmwares/4?boardVersion=2')).status).toBe(404);
  });
});

describe('OTA command', () => {
  const ota = (version?: string) => admin.post('/api/commands', { type: 'ota', target: 'all', ...(version && { version }) });

  beforeEach(async () => {
    await receive(V10C, { type: 'boot', fw: 3, boardVersion: 2 });
  });

  it('sends each collar the firmware of its board', async () => {
    await upload({ code: 5, version: '1.6.0', boardVersion: 1 }, binary(1));
    await upload({ code: 6, version: '1.6.0', boardVersion: 2 }, binary(2));

    expect((await ota('1.6.0')).status).toBe(202);

    await receive(PROTOTYPE, { type: 'pos', latitude: -32.97, longitude: -61.21 });
    const [toPrototype, toV10c] = await poll();

    expect(toPrototype).toMatchObject({
      type: 'ota', collar: PROTOTYPE, version: 5, boardVersion: 1,
    });
    expect(toV10c).toMatchObject({
      type: 'ota', collar: V10C, version: 6, boardVersion: 2,
    });
  });

  it('without a version, installs the latest of each board', async () => {
    await upload({ code: 5, version: '1.6.0', boardVersion: 1 }, binary(1));
    await upload({ code: 8, version: '2.0.0', boardVersion: 2 }, binary(2));
    // Newer, but only documented: can't be installed
    await upload({ code: 9, version: '2.1.0', boardVersion: 2 });

    const res = await ota();

    expect(res.status).toBe(202);
    expect(res.body.command.payload.firmwares.map((f: { code: number }) => f.code)).toEqual([5, 8]);
  });

  it('is refused if a board has no such firmware with its binary, naming the collars', async () => {
    await upload({ code: 5, version: '1.6.0', boardVersion: 1 }, binary(1));
    await upload({ code: 6, version: '1.6.0', boardVersion: 2 });

    const res = await ota('1.6.0');

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('FIRMWARE_NOT_AVAILABLE');
    expect(res.body.message).toContain(`collars ${V10C}`);
    expect(await query('SELECT id FROM commands')).toEqual([]);
  });

  it('shows the result the collar reports after installing', async () => {
    await upload({ code: 6, version: '1.6.0', boardVersion: 2 }, binary(2));
    const { command } = (await admin.post('/api/commands', {
      type: 'ota', target: { collarIds: [collarIds[V10C]] }, version: '1.6.0',
    })).body;

    const [delivered] = await poll();
    await gateway.results([{ id: delivered.id, result: 'ok' }]);
    // The binary was for another board: the collar drops it
    await receive(V10C, { type: 'ota', otaResult: 9 });

    const detail = (await admin.get(`/api/commands/${command.id}`)).body;
    expect(detail.targets[0]).toMatchObject({ result: 'ok', otaResult: 9 });
  });
});
