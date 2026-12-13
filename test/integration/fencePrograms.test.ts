import fs from 'node:fs';
import path from 'node:path';
import {
  describe, it, expect, beforeEach, afterAll,
} from 'vitest';

import rawRfMessageService from '../../src/modules/telemetry/rawRfMessage.service';
import resendService from '../../src/modules/telemetry/resend.service';
import { build, sha256 } from '../../src/modules/fences/fenceProgram.util';
import { EVENT_TYPES } from '../../src/modules/telemetry/rf.constants';
import { gatewayClient, type ApiClient } from './helpers/api';
import {
  resetDatabase, query, closeDatabase, settleReceptions,
} from './helpers/database';
import { createGateway, loggedIn } from './helpers/fixtures';

afterAll(closeDatabase);

// The program of the cases of the collar (collar_proto/test/fence_vectors.json)
const vectors = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../fixtures/fence_vectors.json'),
  'utf8',
));
const ZONES = ['Potrero 1', 'Potrero 2', 'Callejón', 'Tambo'];

type Gateway = ReturnType<typeof gatewayClient>;
let admin: ApiClient;
let esp8266: Gateway;
let gateway32: Gateway;
let groupId: number;
let zoneIds: number[];
let collarId: number;
let cowId: number;

const COLLAR = 12;

// The draft of the program of the cases: fences by zone id, the same rules
const draft = () => ({
  tzMin: -180,
  defaultFence: 0,
  fences: (vectors.program.fences as number[][]).map((zones, i) => ({
    name: ['Noche', 'P1', 'P2', 'Tambo', 'Callejón'][i],
    zoneIds: zones.map((z) => zoneIds[z]),
  })),
  rules: vectors.program.rules,
});

beforeEach(async () => {
  await resetDatabase();
  admin = (await loggedIn('admin', ['admin'])).client;
  esp8266 = gatewayClient(await createGateway());
  gateway32 = gatewayClient(await createGateway({ supportsOta: true }));

  zoneIds = [];
  // eslint-disable-next-line no-restricted-syntax
  for (const [i, zone] of (vectors.program.zones as { points: number[][] }[]).entries()) {
    // eslint-disable-next-line no-await-in-loop
    const res = await admin.post('/api/zones', { name: ZONES[i], zoneTypeId: 1, points: zone.points });
    zoneIds.push(res.body.zone.id);
  }

  groupId = (await admin.post('/api/groups', { name: 'Tambo' })).body.group.id;
  collarId = (await admin.post('/api/collars', { code: COLLAR })).body.collar.id;
  cowId = (await admin.post('/api/cows', {
    alias: 'Ángela', currentCollarId: collarId, groupIds: [groupId],
  })).body.cow.id;
});

type ProgramCommand = { payload: { version: number }; canceled: boolean; status: string };
const programCommands = () => query<ProgramCommand>(
  `SELECT c.payload, c.canceled_at IS NOT NULL AS canceled, t.status FROM commands c
   JOIN command_targets t ON t.command_id = c.id WHERE c.type = 'program' ORDER BY c.id`,
);

// The collar heard by both gateways, a while ago (its receptions settled)
async function heard(extra: object = {}) {
  await Promise.all([esp8266, gateway32].map((g) => g.send({
    collarId: COLLAR, type: 'diag', integrity: 'ok', seq: 1, recordedAt: new Date().toISOString(), ...extra,
  })));
  await settleReceptions();
}

describe('draft', () => {
  it('is saved, and says what keeps it from being published', async () => {
    const saved = await admin.put(`/api/fence-programs/${groupId}`, { ...draft(), defaultFence: null });

    expect(saved.status).toBe(200);
    expect(saved.body.issues).toEqual([{ code: 'DEFAULT_FENCE_MISSING' }]);
    expect((await admin.get(`/api/fence-programs/${groupId}`)).body)
      .toMatchObject({
        draft: { fences: draft().fences }, versions: [], collars: [{ code: COLLAR }],
      });
  });

  it('rejects zones the collar can not take', async () => {
    const big = await admin.post('/api/zones', {
      name: 'Grande',
      zoneTypeId: 1,
      points: Array.from({ length: 17 }, (_, i) => [
        -32.96 + 0.01 * Math.sin((i / 17) * 2 * Math.PI),
        -61.2 + 0.01 * Math.cos((i / 17) * 2 * Math.PI),
      ]),
    });
    const program = draft();
    program.fences.push({ name: 'Grande', zoneIds: [big.body.zone.id] });

    const { issues } = (await admin.put(`/api/fence-programs/${groupId}`, program)).body;

    expect(issues).toEqual([expect.objectContaining({ code: 'ZONE_VERTICES', vertices: 17 })]);
    expect((await admin.post(`/api/fence-programs/${groupId}/publish`)).status).toBe(422);
  });

  it('rejects a transition between fences that do not touch', async () => {
    // To the tambo straight from the second paddock, without the corridor
    const program = draft();
    program.rules = program.rules.map((r: object) => ({ ...r, corridor: null }));

    const { issues } = (await admin.put(`/api/fence-programs/${groupId}`, program)).body;

    expect(issues).toEqual([expect.objectContaining({
      code: 'TRANSITION_NOT_TOUCHING', rule: 2, fromFence: 2, toFence: 3, corridor: null,
    })]);
  });

  it('shows what holds each part of a day', async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());

    const res = await admin.get(`/api/fence-programs/${groupId}/preview?date=2026-12-13`);

    // A Sunday: the second paddock all morning, so no transition to it at 14:00
    expect(res.body.segments.slice(0, 3)).toEqual([
      {
        from: '00:00', to: '08:00', fence: 0, rule: null, transition: null,
      },
      {
        from: '08:00', to: '14:00', fence: 2, rule: 3, transition: null,
      },
      {
        from: '14:00', to: '17:30', fence: 2, rule: 1, transition: null,
      },
    ]);
  });
});

describe('publication', () => {
  it('makes the file of the collar, served to the gateway with its size', async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());

    const res = await admin.post(`/api/fence-programs/${groupId}/publish`);

    // The zones in the order the fences use them first: the tambo before the corridor
    const { zones, fences } = vectors.program;
    const expected = build({
      ...vectors.program,
      version: 1,
      group: groupId,
      zones: [zones[0], zones[1], zones[3], zones[2]],
      fences: fences.map((f: number[]) => f.map((z) => [0, 1, 3, 2].indexOf(z))),
    });
    expect(res.status).toBe(201);
    expect(res.body.version).toMatchObject({
      version: 1, size: expected.length, sha256: sha256(expected),
    });

    const file = await gateway32.get(`/api/rf/programs/${groupId}/1`).buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(file.status).toBe(200);
    expect(file.headers['content-length']).toBe(String(expected.length));
    expect((file.body as Buffer).equals(expected)).toBe(true);
    expect((await gateway32.get(`/api/rf/programs/${groupId}/2`)).status).toBe(404);
  });

  it('sends it to the collars of the group, only through the gateway_32', async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    const { version } = (await admin.post(`/api/fence-programs/${groupId}/publish`)).body;
    await heard();

    expect((await esp8266.poll(16)).body.commands).toEqual([]);
    expect((await gateway32.poll(16)).body.commands).toEqual([{
      id: expect.any(Number),
      collar: COLLAR,
      type: 'program',
      group: groupId,
      version: 1,
      size: version.size,
      sha256: version.sha256,
    }]);
  });

  it('replaces the program still on its way to the collar with the new version', async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    await admin.post(`/api/fence-programs/${groupId}/publish`);
    await admin.post(`/api/fence-programs/${groupId}/publish`);

    expect((await programCommands()).map((c) => [c.payload.version, c.canceled]))
      .toEqual([[1, true], [2, false]]);
  });

  it('does not take a cow in two groups with a program', async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    await admin.post(`/api/fence-programs/${groupId}/publish`);
    const other = (await admin.post('/api/groups', { name: 'Recría' })).body.group.id;
    await admin.put(`/api/cows/${cowId}`, { groupIds: [groupId, other] });
    await admin.put(`/api/fence-programs/${other}`, draft());

    const res = await admin.post(`/api/fence-programs/${other}/publish`);

    expect(res.status).toBe(422);
    expect(res.body.issues).toEqual([expect.objectContaining({
      code: 'COWS_IN_OTHER_PROGRAM', cows: [expect.objectContaining({ cowId, groupId })],
    })]);
  });

  it('does not put a cow in two groups with a program', async () => {
    const other = (await admin.post('/api/groups', { name: 'Recría' })).body.group.id;
    await admin.put(`/api/fence-programs/${other}`, draft());
    await admin.post(`/api/fence-programs/${other}/publish`);
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    await admin.post(`/api/fence-programs/${groupId}/publish`);

    const res = await admin.put(`/api/cows/${cowId}`, { groupIds: [groupId, other] });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('COW_IN_TWO_PROGRAMS');
  });
});

describe('collars that change group', () => {
  beforeEach(async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    await admin.post(`/api/fence-programs/${groupId}/publish`);
  });

  it('delete the program when the cow leaves the group', async () => {
    await admin.put(`/api/cows/${cowId}`, { groupIds: [] });

    expect((await programCommands()).map((c) => [c.payload.version, c.canceled]))
      .toEqual([[1, true], [0, false]]);
  });

  it('delete it when the collar leaves the cow, and the new one gets it', async () => {
    const other = (await admin.post('/api/collars', { code: 13 })).body.collar.id;

    await admin.put(`/api/cows/${cowId}`, { currentCollarId: other });

    expect(await query(`SELECT t.collar_id, c.payload->>'version' AS version FROM commands c
      JOIN command_targets t ON t.command_id = c.id WHERE c.canceled_at IS NULL ORDER BY t.collar_id`))
      .toEqual([{ collar_id: collarId, version: '0' }, { collar_id: other, version: '1' }]);
  });
});

describe('messages of the collar', () => {
  // Extended 2: result, group, version, fence, state, rule, attempts
  const status = (version: number, state = 0x02) => Buffer.from([
    0, groupId, 0, version, 1, state, 0, 0,
  ]).toString('hex');
  let seq = 0;

  async function receive(extType: number, extData: string) {
    seq += 1;
    await esp8266.send({
      collarId: COLLAR, type: 'ext', integrity: 'ok', seq: seq % 16, extType, extData, recordedAt: new Date().toISOString(),
    });
    await rawRfMessageService.processPendingMessages();
  }

  beforeEach(async () => {
    await admin.put(`/api/fence-programs/${groupId}`, draft());
    await admin.post(`/api/fence-programs/${groupId}/publish`);
  });

  it('keep the state of the program in the collar', async () => {
    await query("UPDATE command_targets SET status = 'done', result = 'ok'");
    await receive(2, status(1));

    const { collars } = (await admin.get(`/api/fence-programs/${groupId}`)).body;
    expect(collars).toEqual([expect.objectContaining({
      summary: 'upToDate',
      reported: expect.objectContaining({
        result: 'report', group: groupId, version: 1, fence: 1, timeValid: true, zone: 'inside',
      }),
    })]);
  });

  it('send the program again to a collar that reports another one and is not downloading it', async () => {
    await query("UPDATE command_targets SET status = 'done', result = 'ok'");
    await query("UPDATE commands SET created_at = created_at - interval '7 hours'");

    // Still downloading it (bit 3): nothing
    await receive(2, status(0, 0x0a));
    expect(await programCommands()).toHaveLength(1);

    await receive(2, status(0));
    expect((await programCommands()).map((c) => [c.payload.version, c.status]))
      .toEqual([[1, 'done'], [1, 'pending']]);
  });

  it('record the exits the collar confirmed, with the fence of its program', async () => {
    await receive(2, status(1));
    // Exit (1) of fence 1, 25 m outside, outside (bits 4-5 = 2)
    await receive(3, '0101ffe70022');

    expect(await query(
      'SELECT metadata FROM events WHERE event_type_id = $1',
      [EVENT_TYPES.FENCE_EXIT],
    )).toEqual([{
      metadata: expect.objectContaining({
        event: 'exit', fence: 1, fenceName: 'P1', distanceM: -25, zone: 'outside', version: 1,
      }),
    }]);
  });
});

describe('resend', () => {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const frame = (s: number, minutesAgo: number) => esp8266.send({
    collarId: COLLAR, type: 'diag', integrity: 'ok', seq: s, voltage: 3.9, recordedAt: at(minutesAgo),
  });

  it('asks the collar for the frames no gateway got, once', async () => {
    await frame(3, 20);
    await frame(6, 10);
    await settleReceptions();

    expect(await resendService.requestMissing()).toBe(1);
    expect(await resendService.requestMissing()).toBe(0);

    await heard({ seq: 7 });
    expect((await esp8266.poll(16)).body.commands).toEqual([expect.objectContaining({
      type: 'resend', collar: COLLAR, seqs: [4, 5],
    })]);
  });

  it('does not ask before the other gateways had a minute to post them', async () => {
    await frame(3, 20);
    await frame(6, 0);

    expect(await resendService.requestMissing()).toBe(0);
  });

  it('keeps how old a frame sent again was', async () => {
    await esp8266.send({
      collarId: COLLAR, type: 'diag', integrity: 'ok', seq: 4, recordedAt: at(15), retransmit: { ageS: 900 },
    });

    expect(await query('SELECT data FROM raw_rf_messages')).toEqual([{ data: { retransmitAgeS: 900 } }]);
  });
});
