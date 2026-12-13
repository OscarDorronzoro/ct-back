import {
  describe, it, expect, beforeEach, afterAll, vi,
} from 'vitest';
import webpush from 'web-push';

import runInOrder from '../../src/shared/utils/runInOrder';
import rawRfMessageService from '../../src/modules/telemetry/rawRfMessage.service';
import notificationService from '../../src/modules/notifications/notification.service';
import { EVENT_TYPES, INVALID_REASONS } from '../../src/modules/telemetry/rf.constants';
import { gatewayClient, type ApiClient } from './helpers/api';
import { resetDatabase, query, closeDatabase } from './helpers/database';
import { createGateway, loggedIn } from './helpers/fixtures';

// The push services are outside: what would be sent is checked on the mock
vi.mock('web-push', () => ({ default: { sendNotification: vi.fn() } }));
const sendNotification = vi.mocked(webpush.sendNotification);

afterAll(closeDatabase);

// The field (general zone, ~2 km) and a small exclusion zone inside it, near its south edge.
// [lat, lon] as the API takes them.
const square = (lat: number, lon: number, half: number) => [
  [lat - half, lon - half],
  [lat - half, lon + half],
  [lat + half, lon + half],
  [lat + half, lon - half],
];
const FIELD = square(-32.97, -61.21, 0.01);
const EXCLUSION = square(-32.977, -61.208, 0.0005);

// Points ~170-330 m apart: plausible moves for a cow every few minutes
const IN_FIELD = { latitude: -32.9785, longitude: -61.208 };
const OUTSIDE = { latitude: -32.9815, longitude: -61.208 };
const IN_EXCLUSION = { latitude: -32.977, longitude: -61.208 };

const COLLAR_CODE = 12;

interface Setup {
  admin: ApiClient;
  gateway: ReturnType<typeof gatewayClient>;
  cowId: number;
  collarId: number;
  fieldId: number;
  exclusionId: number;
  // Time of the n-th message: n minutes after the collar was put on the cow
  at: (minutes: number) => string;
}

let setup: Setup;

beforeEach(async () => {
  await resetDatabase();
  sendNotification.mockReset();
  sendNotification.mockResolvedValue({ statusCode: 201, body: '', headers: {} });

  const { client: admin } = await loggedIn('admin', ['admin']);
  const gateway = gatewayClient(await createGateway());

  const field = await admin.post('/api/zones', { name: 'Campo', zoneTypeId: 1, points: FIELD });
  const exclusion = await admin.post('/api/zones', { name: 'Laguna', zoneTypeId: 6, points: EXCLUSION });
  const collar = await admin.post('/api/collars', { code: COLLAR_CODE });
  const cow = await admin.post('/api/cows', { alias: 'Ángela', currentCollarId: collar.body.collar.id });

  // The collar belongs to the cow from now on: its messages come after
  const start = Date.now() + 1000;

  setup = {
    admin,
    gateway,
    cowId: cow.body.cow.id,
    collarId: collar.body.collar.id,
    fieldId: field.body.zone.id,
    exclusionId: exclusion.body.zone.id,
    at: (minutes) => new Date(start + minutes * 60_000).toISOString(),
  };
});

// A message of the collar: a position by default
function message(minutes: number, values: object = IN_FIELD) {
  return {
    collarId: COLLAR_CODE,
    type: 'pos',
    integrity: 'ok',
    recordedAt: setup.at(minutes),
    hdop: 1.1,
    rssi: -80,
    snr: 8,
    ...IN_FIELD,
    ...values,
  };
}

// One after another: the reception order is the processing order
async function receive(...messages: object[]) {
  await runInOrder(messages, async (body: object) => {
    const res = await setup.gateway.send(body);
    expect(res.status).toBe(202);
  });
}

const process = () => rawRfMessageService.processPendingMessages();

const events = (types?: number[]) => query<{ event_type_id: number; zone_id: number | null }>(
  `SELECT event_type_id, zone_id, cow_id, position_id FROM events
   WHERE $1::int[] IS NULL OR event_type_id = ANY($1) ORDER BY id`,
  [types ?? null],
);

const ZONE_EVENTS = [
  EVENT_TYPES.FIELD_EXIT,
  EVENT_TYPES.FIELD_RETURN,
  EVENT_TYPES.EXCLUSION_ENTER,
  EVENT_TYPES.EXCLUSION_EXIT,
];

describe('reception', () => {
  it('takes messages only with the key of an active gateway', async () => {
    const body = message(0);

    expect((await gatewayClient('').send(body)).status).toBe(401);
    expect((await gatewayClient('gw_wrong').send(body)).status).toBe(401);
    expect((await setup.gateway.send(body)).status).toBe(202);

    await query('UPDATE gateways SET revoked_at = now()');
    expect((await setup.gateway.send(body)).status).toBe(401);

    const stored = await query('SELECT collar_code, processed_at FROM raw_rf_messages');
    expect(stored).toEqual([{ collar_code: COLLAR_CODE, processed_at: null }]);
  });

  it('rejects malformed messages', async () => {
    const res = await setup.gateway.send({ ...message(0), latitude: 'south' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
    expect(res.body.issues[0].path).toBe('body.latitude');
  });

  it('takes a damaged frame (CRC failed) whatever it decoded into, as a corrupted frame', async () => {
    const res = await setup.gateway.send({
      ...message(0), integrity: 'bad', latitude: 512.7, seq: 99999, crc: false,
    });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: 'invalid', invalidReasonId: INVALID_REASONS.CORRUPTED_FRAME,
    });

    await process();
    const [stored] = await query('SELECT collar_code, location, seq, rssi, processed_at FROM raw_rf_messages');
    expect(stored).toMatchObject({
      collar_code: COLLAR_CODE, location: null, seq: null, rssi: -80,
    });
    expect(stored.processed_at).not.toBeNull();
    expect(await query('SELECT id FROM positions')).toEqual([]);
  });
});

describe('messages without a position', () => {
  it('takes boot, diag and a position without fix, without coordinates, and processes them', async () => {
    const noPosition = { latitude: null, longitude: null, hdop: null };
    // The diag doesn't even bring the keys
    const diag = {
      collarId: COLLAR_CODE, type: 'diag', integrity: 'ok', recordedAt: setup.at(1), gpsLink: 0,
    };

    await receive(
      message(0, { type: 'boot', fw: 3, ...noPosition }),
      diag,
      message(2, noPosition),
    );
    await process();

    const reasons = await query<{ type: string; invalid_reason_id: number; processed: boolean }>(
      'SELECT type, invalid_reason_id, processed_at IS NOT NULL AS processed FROM raw_rf_messages ORDER BY id',
    );
    expect(reasons).toEqual([
      { type: 'boot', invalid_reason_id: INVALID_REASONS.OK, processed: true },
      { type: 'diag', invalid_reason_id: INVALID_REASONS.OK, processed: true },
      { type: 'pos', invalid_reason_id: INVALID_REASONS.OUT_OF_RANGE, processed: true },
    ]);
    expect((await events([EVENT_TYPES.BOOT, EVENT_TYPES.DIAG])).map((e) => e.event_type_id))
      .toEqual([EVENT_TYPES.BOOT, EVENT_TYPES.DIAG]);
    expect(await query('SELECT id FROM positions')).toEqual([]);
  });
});

describe('messages of the gateway', () => {
  it('lists them by date, the newest first, of every collar mixed', async () => {
    await receive(
      message(2),
      { ...message(0), collarId: 99 },
      { ...message(1), collarId: 98 },
    );

    // The messages of the tests are a little in the future
    const range = `dateFrom=${setup.at(-1)}&dateTo=${setup.at(10)}`;
    const read = async (order = '') => (await setup.admin.get(`/api/rf?${range}${order}`))
      .body.map((m: { collarCode: number }) => m.collarCode);

    expect(await read()).toEqual([COLLAR_CODE, 98, 99]);
    expect(await read('&order=asc')).toEqual([99, 98, COLLAR_CODE]);
  });
});

describe('processing of positions', () => {
  it('stores the position with its cow and the smallest zone that contains it', async () => {
    await receive(message(0, IN_FIELD), message(3, IN_EXCLUSION), message(6, OUTSIDE));
    await process();

    const positions = await query('SELECT cow_id, zone_id FROM positions ORDER BY recorded_at');
    expect(positions).toEqual([
      { cow_id: setup.cowId, zone_id: setup.fieldId },
      { cow_id: setup.cowId, zone_id: setup.exclusionId },
      { cow_id: setup.cowId, zone_id: null },
    ]);

    const pending = await query('SELECT id FROM raw_rf_messages WHERE processed_at IS NULL');
    expect(pending).toEqual([]);
  });

  it('marks invalid messages with their reason and stores no position for them', async () => {
    await receive(
      message(0),
      // The same fix again
      message(0),
      // 1.4 km in a minute
      message(1, { latitude: -32.9655 }),
      // Outside the area of the gateway
      message(2, { latitude: -33.5 }),
      // A collar nobody registered
      { ...message(3), collarId: 99 },
    );
    await process();

    const reasons = await query<{ invalid_reason_id: number }>(
      'SELECT invalid_reason_id FROM raw_rf_messages ORDER BY id',
    );
    const [ok, repeated, jump, far, unknown] = reasons.map((r) => r.invalid_reason_id);
    expect(ok).toBe(INVALID_REASONS.OK);
    expect(repeated).toBe(INVALID_REASONS.REPEATED_POSITION);
    // One of the impossible movement reasons (6..11): it breaks several of their limits
    expect(jump).toBeGreaterThanOrEqual(INVALID_REASONS.IMPOSSIBLE_MOVEMENT);
    expect(jump).toBeLessThanOrEqual(INVALID_REASONS.IMPOSSIBLE_MOVEMENT + 5);
    expect(far).toBe(INVALID_REASONS.WRONG_LOCATION);
    expect(unknown).toBe(INVALID_REASONS.UNKNOWN_COLLAR);
    expect(await query('SELECT id FROM positions')).toHaveLength(1);
  });

  it('takes a repeated fix (fresh: false) whose original message was lost', async () => {
    await receive(
      message(0, { seq: 1 }),
      // The collar repeats its last fix, already received
      message(5, { seq: 2, fresh: false }),
      // A new fix the gateway never got (message lost), repeated later
      message(15, { seq: 4, fresh: false, latitude: -32.98 }),
    );
    await process();

    const reasons = await query<{ invalid_reason_id: number }>(
      'SELECT invalid_reason_id FROM raw_rf_messages ORDER BY id',
    );
    expect(reasons.map((r) => r.invalid_reason_id)).toEqual([
      INVALID_REASONS.OK,
      INVALID_REASONS.REPEATED_POSITION,
      INVALID_REASONS.OK,
    ]);
    expect(await query('SELECT id FROM positions')).toHaveLength(2);
  });

  it('takes the accuracy of the collar, or reads its quality code by the firmware it reported', async () => {
    const step = (n: number) => ({ latitude: IN_FIELD.latitude + n * 0.0005, hdop: null });
    await receive(
      // The collar hasn't reported its firmware: HDOP × 10
      message(0, { ...step(0), qualityCode: 16 }),
      message(3, {
        type: 'boot', fw: 6, latitude: null, longitude: null, hdop: null,
      }),
      // The boot of the same batch already counts: the accuracy code of firmware 6
      message(4, { ...step(1), qualityCode: 45 }),
      message(7, { ...step(2), qualityCode: 63 }),
      message(10, { ...step(3), accuracy: 3.5 }),
      message(13, { ...step(4), hdop: 1.1 }),
    );
    await process();

    const accuracies = await query<{ accuracy: number | null }>(
      'SELECT accuracy FROM positions ORDER BY recorded_at',
    );
    expect(accuracies.map((p) => p.accuracy)).toEqual([8, 40, null, 3.5, 5.5]);
  });

  it('rejects a quality code out of its 6 bits', async () => {
    const res = await setup.gateway.send(message(0, { qualityCode: 64 }));
    expect(res.status).toBe(400);
  });
});

describe('two gateways', () => {
  // The same transmission received by another gateway, with its own clock and signal
  const heardAgain = (body: object, seconds: number) => ({
    ...body,
    recordedAt: new Date(new Date((body as { recordedAt: string }).recordedAt).getTime()
      + seconds * 1000).toISOString(),
    rssi: -110,
  });

  it('stores the second reception of a transmission as a duplicate, without processing it again', async () => {
    const other = gatewayClient(await createGateway());
    const pos = message(0, { seq: 7 });
    // Radio reconfigured (bit 4): a diag event and a radioRecovered one
    const diag = {
      collarId: COLLAR_CODE,
      type: 'diag',
      integrity: 'ok',
      recordedAt: setup.at(1),
      seq: 8,
      problems: 16,
      rssi: -80,
    };

    await receive(pos, diag);
    const res = await other.send(heardAgain(pos, 1));
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: 'invalid', invalidReasonId: INVALID_REASONS.DUPLICATE_RECEPTION,
    });
    expect((await other.send(heardAgain(diag, -2))).status).toBe(202);
    await process();

    const stored = await query<{ invalid_reason_id: number; rssi: number }>(
      'SELECT invalid_reason_id, rssi FROM raw_rf_messages ORDER BY id',
    );
    expect(stored).toEqual([
      { invalid_reason_id: INVALID_REASONS.OK, rssi: -80 },
      { invalid_reason_id: INVALID_REASONS.OK, rssi: -80 },
      { invalid_reason_id: INVALID_REASONS.DUPLICATE_RECEPTION, rssi: -110 },
      { invalid_reason_id: INVALID_REASONS.DUPLICATE_RECEPTION, rssi: -110 },
    ]);
    expect(await query('SELECT id FROM positions')).toHaveLength(1);
    expect(await events([EVENT_TYPES.DIAG, EVENT_TYPES.RADIO_RECOVERED])).toHaveLength(2);
  });

  it('keeps apart what is not the same transmission', async () => {
    const pos = message(0, { seq: 7 });

    await receive(
      pos,
      // Out of the 30 s window: the sequence number came around again
      heardAgain(pos, 31),
      // Another sequence number, another position, another collar
      heardAgain({ ...pos, seq: 8 }, 1),
      heardAgain({ ...pos, latitude: -32.979 }, 1),
      heardAgain({ ...pos, collarId: 13 }, 1),
      // A damaged frame, and a message without sequence number (gateway before message types)
      heardAgain({ ...pos, integrity: 'bad' }, 1),
    );
    await receive(message(10), message(10));

    const reasons = await query<{ invalid_reason_id: number }>(
      'SELECT invalid_reason_id FROM raw_rf_messages ORDER BY id',
    );
    expect(reasons.map((r) => r.invalid_reason_id))
      .not.toContain(INVALID_REASONS.DUPLICATE_RECEPTION);
  });

  it('stores one original when both gateways post at the same time', async () => {
    const other = gatewayClient(await createGateway());
    const pos = message(0, { seq: 7 });

    await Promise.all([setup.gateway.send(pos), other.send(heardAgain(pos, 0))]);

    const reasons = await query<{ invalid_reason_id: number }>(
      'SELECT invalid_reason_id FROM raw_rf_messages ORDER BY invalid_reason_id',
    );
    expect(reasons.map((r) => r.invalid_reason_id)).toEqual([
      INVALID_REASONS.OK, INVALID_REASONS.DUPLICATE_RECEPTION,
    ]);
  });
});

describe('repeater', () => {
  // The transmission forwarded by the repeater 1 and heard by a gateway: rssi and snr of the
  // repeater, relay with how the repeater heard the collar. recordedAt already discounts the delay.
  const relayed = (body: object, seconds = 0) => ({
    ...body,
    recordedAt: new Date(new Date((body as { recordedAt: string }).recordedAt).getTime()
      + seconds * 1000).toISOString(),
    rssi: -97,
    snr: 6.25,
    freqErr: 812,
    relay: {
      id: 1, rssi: -118, snr: -9.5, freqErr: -1340, delayMs: 2140,
    },
  });

  it('stores who forwarded the message and how it heard the collar', async () => {
    await receive(relayed(message(0, { seq: 7 })));

    expect(await query(`SELECT rssi, snr, relay_id, relay_rssi, relay_snr, relay_freq_err, relay_delay_ms,
      data FROM raw_rf_messages`)).toEqual([{
      rssi: -97,
      snr: 6.25,
      relay_id: 1,
      relay_rssi: -118,
      relay_snr: -9.5,
      relay_freq_err: -1340,
      relay_delay_ms: 2140,
      data: { freqErr: 812 },
    }]);
  });

  it('leaves the relay empty for a message heard directly', async () => {
    await receive(message(0, { seq: 7 }));

    expect(await query('SELECT relay_id, relay_rssi FROM raw_rf_messages'))
      .toEqual([{ relay_id: null, relay_rssi: null }]);
  });

  it('rejects a relay without a valid repeater', async () => {
    const res = await setup.gateway.send({ ...relayed(message(0)), relay: { id: 0, rssi: -118 } });

    expect(res.status).toBe(400);
  });

  it('stores the forward of a transmission already heard directly as a duplicate', async () => {
    const pos = message(0, { seq: 7 });
    await receive(pos);

    // Its recordedAt rounded to the second: up to a second apart
    const res = await setup.gateway.send(relayed(pos, 1));

    expect(res.body).toMatchObject({ invalidReasonId: INVALID_REASONS.DUPLICATE_RECEPTION });
    await process();
    expect(await query('SELECT id FROM positions')).toHaveLength(1);
  });

  it('takes the signal of the collar from how the repeater heard it', async () => {
    await receive(relayed(message(0, { seq: 7 })));
    await process();
    type Row = { id: number; signal_strength: number };
    const [{ id, signal_strength: strength }] = await query<Row>(
      'SELECT id, signal_strength FROM positions',
    );

    // rssi -118, snr -9.5: the weak link of the collar, not the strong one of the repeater
    expect(strength).toBe(Math.round(((-118 + 140) / 70) * 10 + ((-9.5 + 17) / 23) * 90));
    const res = await setup.admin.get(`/api/positions/${id}`);
    expect(res.body.signal).toMatchObject({
      rssi: -118, snr: -9.5, relay: { id: 1, rssi: -97, snr: 6.25 },
    });
  });
});

describe('events of the collar', () => {
  // A message without a position (diag, ext): only the fields of the collar
  const noPosition = (minutes: number, values: object) => ({
    collarId: COLLAR_CODE, integrity: 'ok', recordedAt: setup.at(minutes), ...values,
  });
  const types = async () => (await events()).map((e) => e.event_type_id);

  it('records the problems of a firmware 4 Diag, only the ones that need it', async () => {
    await receive(
      // GPS without data (bit 0), radio reconfigured (4) and settings lost (5)
      noPosition(0, {
        type: 'diag', problems: 0b110001, problemDetail: 0, problemCount: 2, diagReason: 'fault',
      }),
      // Only informational: a GPS window without fix (2) and the GPS time rejected (3)
      noPosition(1, {
        type: 'diag', problems: 0b1100, problemDetail: 2, problemCount: 1, diagReason: 'summary',
      }),
    );
    await process();

    expect(await types()).toEqual([
      EVENT_TYPES.DIAG,
      EVENT_TYPES.GPS_FAILURE,
      EVENT_TYPES.RADIO_RECOVERED,
      EVENT_TYPES.CONFIG_LOST,
      EVENT_TYPES.DIAG,
    ]);
  });

  it('keeps reading the GPS link of a firmware 3 Diag', async () => {
    await receive(noPosition(0, { type: 'diag', gpsLink: 2, gpsChars: 0 }));
    await process();

    expect(await types()).toEqual([EVENT_TYPES.DIAG, EVENT_TYPES.GPS_FAILURE]);
  });

  it('takes the extended messages, with their subtype', async () => {
    await receive(noPosition(0, { type: 'ext', extType: 1, extData: '0a0b0c' }));
    await process();

    const [stored] = await query<{ invalid_reason_id: number }>('SELECT invalid_reason_id FROM raw_rf_messages');
    expect(stored.invalid_reason_id).toBe(INVALID_REASONS.OK);

    const res = await setup.admin.get(`/api/collars/${setup.collarId}/events`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([expect.objectContaining({
      type: 'extMessage', metadata: { extType: 1, extData: '0a0b0c' },
    })]);
  });

  it('lists the latest events of a collar, the newest first, with their names', async () => {
    await receive(noPosition(0, { type: 'boot', fw: 4 }), noPosition(5, { type: 'diag', problems: 0 }));
    await process();

    const res = await setup.admin.get(`/api/collars/${setup.collarId}/events?limit=2`);

    expect(res.body.map((e: { type: string }) => e.type)).toEqual(['diag', 'firmwareChanged']);
    expect((await setup.admin.get('/api/collars/999/events')).status).toBe(404);
  });

  it('records the sleep, and the wake with the next message', async () => {
    await receive(message(0, { type: 'sleep', sleepMin: 60 }), message(60));
    await process();

    const found = await events([EVENT_TYPES.SLEEP, EVENT_TYPES.WAKE]);
    expect(found.map((e) => e.event_type_id)).toEqual([EVENT_TYPES.SLEEP, EVENT_TYPES.WAKE]);
  });

  it('records the battery levels once each, recovering only 100 mV above the low threshold', async () => {
    await receive(
      message(0, { voltage: 3.5 }), // low (< 3.55 V)
      message(3, { voltage: 3.6 }), // still low
      message(6, { voltage: 3.4 }), // critical (< 3.45 V)
      message(9, { voltage: 3.52 }), // back to low: not an event
      message(12, { voltage: 3.7 }), // recovered (>= 3.65 V)
    );
    await process();

    const battery = [
      EVENT_TYPES.BATTERY_LOW, EVENT_TYPES.BATTERY_CRITICAL, EVENT_TYPES.BATTERY_RECOVERED,
    ];
    const found = await events(battery);
    expect(found.map((e) => e.event_type_id)).toEqual(battery);
  });
});

describe('zone events of the cow', () => {
  it('records leaving and coming back to the field, each with two positions in a row', async () => {
    await receive(
      message(0, IN_FIELD),
      message(3, OUTSIDE), // one outside: GPS noise, nothing yet
      message(6, OUTSIDE), // the second one: left the field
      message(9, OUTSIDE),
      message(12, IN_FIELD),
      message(15, IN_FIELD), // back
    );
    await process();

    const found = await events(ZONE_EVENTS);
    expect(found).toEqual([
      expect.objectContaining({
        event_type_id: EVENT_TYPES.FIELD_EXIT, zone_id: null, cow_id: setup.cowId,
      }),
      expect.objectContaining({ event_type_id: EVENT_TYPES.FIELD_RETURN }),
    ]);
  });

  it('ignores a single position outside', async () => {
    await receive(message(0, IN_FIELD), message(3, OUTSIDE), message(6, IN_FIELD));
    await process();

    expect(await events(ZONE_EVENTS)).toEqual([]);
  });

  it('records entering and leaving an exclusion zone, with the zone', async () => {
    await receive(
      message(0, IN_FIELD),
      message(3, IN_EXCLUSION),
      message(6, IN_EXCLUSION),
      message(9, IN_FIELD),
      message(12, IN_FIELD),
    );
    await process();

    const found = await events(ZONE_EVENTS);
    expect(found.map((e) => [e.event_type_id, e.zone_id])).toEqual([
      [EVENT_TYPES.EXCLUSION_ENTER, setup.exclusionId],
      [EVENT_TYPES.EXCLUSION_EXIT, setup.exclusionId],
    ]);
  });

  it('keeps the state of the cow between batches (from its last events)', async () => {
    const path = [IN_FIELD, OUTSIDE, OUTSIDE, OUTSIDE, OUTSIDE];
    const steps = path.map((point, i) => message(i * 3, point));

    // One message per batch, like the job every 5 seconds
    await runInOrder(steps, async (step: object) => {
      await receive(step);
      await process();
    });

    const found = await events(ZONE_EVENTS);
    expect(found.map((e) => e.event_type_id)).toEqual([EVENT_TYPES.FIELD_EXIT]);
  });
});

describe('notifications', () => {
  // A user's device with notifications turned on
  async function subscribedDevice() {
    const { client } = await loggedIn('ana', ['viewer']);
    const subscription = {
      endpoint: 'https://push.example.com/send/device-1',
      keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
    };
    expect((await client.put('/api/notifications/push/subscription', subscription)).status).toBe(204);
    return client;
  }

  const sentPayloads = () => sendNotification.mock.calls
    .map(([, payload]) => JSON.parse(payload as string));

  it('notifies the exit from the field once, with the cow, and opens the map on it', async () => {
    await subscribedDevice();
    const path = [IN_FIELD, OUTSIDE, OUTSIDE, OUTSIDE];
    await receive(...path.map((point, i) => message(i * 3, point)));
    await process();

    expect(await notificationService.deliverNewEvents()).toBe(1);
    expect(sendNotification).toHaveBeenCalledOnce();
    expect(sendNotification.mock.calls[0][0]).toMatchObject({ endpoint: 'https://push.example.com/send/device-1' });
    expect(sentPayloads()[0]).toMatchObject({
      title: 'Vaca fuera del campo',
      url: `/?cow=${setup.cowId}`,
    });
    expect(sentPayloads()[0].body).toContain('Ángela (collar 12) salió del campo');

    // Already delivered: the cursor moved past it
    expect(await notificationService.deliverNewEvents()).toBe(0);
    expect(sendNotification).toHaveBeenCalledOnce();
  });

  it('notifies entering an exclusion zone, naming it, but not the returns', async () => {
    await subscribedDevice();
    const path = [IN_FIELD, IN_EXCLUSION, IN_EXCLUSION, IN_FIELD, IN_FIELD];
    await receive(...path.map((point, i) => message(i * 3, point)));
    await process();
    await notificationService.deliverNewEvents();

    expect(sentPayloads().map((p) => p.title)).toEqual(['Vaca en zona de exclusión']);
    expect(sentPayloads()[0].body).toContain('entró a «Laguna»');
  });

  it("doesn't notify old events (a gateway sending its queue late)", async () => {
    await subscribedDevice();
    await receive(message(0, IN_FIELD), message(3, OUTSIDE), message(6, OUTSIDE));
    await process();

    const inAnHour = new Date(Date.now() + 60 * 60_000);
    expect(await notificationService.deliverNewEvents(inAnHour)).toBe(1);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('stops after logging out on the device', async () => {
    const device = await subscribedDevice();
    await device.post('/api/auth/logout');

    await receive(message(0, IN_FIELD), message(3, OUTSIDE), message(6, OUTSIDE));
    await process();
    await notificationService.deliverNewEvents();

    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('forgets a device the push service says is gone', async () => {
    await subscribedDevice();
    sendNotification.mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410 }));

    await receive(message(0, IN_FIELD), message(3, OUTSIDE), message(6, OUTSIDE));
    await process();
    await notificationService.deliverNewEvents();

    expect(await query('SELECT id FROM push_subscriptions')).toEqual([]);
  });

  it('sends a test notification to the devices of the user', async () => {
    const device = await subscribedDevice();

    const res = await device.post('/api/notifications/push/test');

    expect(res.body).toEqual({ sent: 1 });
    expect(sentPayloads()[0].title).toBe('Notificación de prueba');
  });
});

describe('collars', () => {
  it('gives different codes to collars created at the same time', async () => {
    const created = await Promise.all([1, 2, 3, 4].map(() => setup.admin.post('/api/collars', {})));

    expect(created.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(created.map((r) => r.body.collar.code)).size).toBe(4);
  });
});
