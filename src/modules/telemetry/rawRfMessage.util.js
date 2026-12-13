import { FACTORY_PARAMS } from '../devices/collarParams.constants';
import {
  EVENT_TYPES, INVALID_REASONS, MESSAGE_TYPES, INTEGRITY,
} from './rf.constants';

// Pure rules of the messages of the gateway: what is stored on reception, the location check, the
// signal and the battery level. The processing (rawRfMessage.service) uses them.

// Recovery needs this margin over batteryLow, so readings around the threshold don't flap
const BATTERY_HYSTERESIS_MV = 100;

// Voltages outside this range are not battery readings (noise)
const MIN_VOLTAGE = 2;
const MAX_VOLTAGE = 5;

// Fields stored in their own columns, and the state of the gateway (queueFree), not stored with the
// message. Any other field sent by the gateway goes to `data`.
const COLUMN_FIELDS = [
  'collarId', 'latitude', 'longitude', 'recordedAt', 'type', 'integrity', 'raw', 'seq',
  'speed', 'altitude', 'satellitesCount', 'hdop', 'rssi', 'snr', 'voltage', 'crc', 'queueFree',
  'relay', 'retransmit',
];

export function hasPosition(type) {
  return !type || type === MESSAGE_TYPES.POS || type === MESSAGE_TYPES.SLEEP;
}

// Estimated error (m, 1 sigma) of a position. Firmware >= 6 sends it (`accuracy`); older ones, the
// HDOP. `qualityCode`: the gateway didn't know the firmware of the collar, and its code (the one
// reported last) decides how to read it: the 6-bit accuracy code of firmware 6 (63: unknown) or
// the HDOP × 10 of the older ones. null: no estimate.
const UERE = 5; // user equivalent range error (m), of the GPS of the collar
const ACCURACY_MIN_FW = 6;
const UNKNOWN_QUALITY = 63;

export function positionAccuracy(raw, firmwareCode) {
  const { accuracy, qualityCode } = raw.data ?? {};

  if (Number.isFinite(accuracy) && accuracy >= 0) {
    return accuracy;
  }

  if (Number.isInteger(qualityCode)) {
    if ((firmwareCode ?? 0) >= ACCURACY_MIN_FW) {
      if (qualityCode >= UNKNOWN_QUALITY) {
        return null;
      }
      // 0.5 m steps up to 20 m, then 4 m steps
      return qualityCode < 40 ? qualityCode * 0.5 : 20 + (qualityCode - 40) * 4;
    }
    return qualityCode > 0 ? (qualityCode / 10) * UERE : null;
  }

  return raw.hdop ? raw.hdop * UERE : null;
}

function isPrimitive(value) {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function normalizeRssi(rssi) {
  if (rssi == null) return null;

  const minVal = -140;
  const maxVal = -70;

  const value = ((rssi - minVal) / (maxVal - minVal)) * 100;

  return Math.max(0, Math.min(100, value));
}

function normalizeSnr(snr) {
  if (snr == null) return null;

  const minVal = -17;
  const maxVal = 6;

  const value = ((snr - minVal) / (maxVal - minVal)) * 100;

  return Math.max(0, Math.min(100, value));
}

export function computeSignalStrength(rssi, snr) {
  const rssiScore = normalizeRssi(rssi);
  const snrScore = normalizeSnr(snr);

  if (rssiScore == null && snrScore == null) return null;

  let rssiWeight = 0.1;
  let snrWeight = 0.9;

  if (snrScore == null) {
    rssiWeight = 1;
    snrWeight = 0;
  }

  if (rssiScore == null) {
    snrWeight = 1;
    rssiWeight = 0;
  }

  return Math.round(rssiScore * rssiWeight + snrScore * snrWeight);
}

// Signal of the link of the collar: through a repeater, how the repeater heard it (the rssi and snr
// of the message are how the gateway heard the repeater)
export function collarSignal(raw) {
  return raw.relayId
    ? { rssi: raw.relayRssi, snr: raw.relaySnr }
    : { rssi: raw.rssi, snr: raw.snr };
}

// Location checks done on reception. Returns the invalid reason.
export function checkLocation(latitude, longitude) {
  // The message came without a position (the collar has no fix)
  if (latitude == null || longitude == null) {
    return INVALID_REASONS.OUT_OF_RANGE;
  }

  // The collar GPS has no valid fix.
  if (latitude === 0 && longitude === 0) {
    return INVALID_REASONS.GPS_UNINITIALIZED;
  }

  // No reliable position (the collar never had a fix), or invalid because of RF channel noise.
  // Keep the message because RSSI, SNR and other metadata may still
  // be useful for analyzing the transmission.
  if (latitude === -1 || longitude === -1) {
    return INVALID_REASONS.OUT_OF_RANGE;
  }

  // For now, use a hardcoded geographic range around the gateway.
  if (
    latitude > -32.8
    || latitude < -33
    || longitude > -61.1
    || longitude < -61.3
  ) {
    return INVALID_REASONS.WRONG_LOCATION;
  }

  return INVALID_REASONS.OK;
}

// Battery level after a reading: one of BATTERY_EVENTS
export function batteryLevel(voltage, params, previous) {
  const mv = Math.round(voltage * 1000);
  const { batteryLow, batteryCritical } = { ...FACTORY_PARAMS, ...params };

  if (mv < batteryCritical) {
    return EVENT_TYPES.BATTERY_CRITICAL;
  }

  if (mv < batteryLow) {
    // Going up from critical to low is not an event
    return previous === EVENT_TYPES.BATTERY_CRITICAL
      ? EVENT_TYPES.BATTERY_CRITICAL
      : EVENT_TYPES.BATTERY_LOW;
  }

  if (mv >= batteryLow + BATTERY_HYSTERESIS_MV) {
    return EVENT_TYPES.BATTERY_RECOVERED;
  }

  return previous;
}

// Row to store from the body sent by the gateway (already validated).
// Filler values of the gateway (latitude -1, hdop 1.0, voltage 0) are stored as null.
export function buildRawRfMessage(body, gatewayId) {
  const {
    collarId, latitude, longitude, type, integrity, voltage, hdop,
  } = body;

  const data = Object.fromEntries(
    Object.entries(body)
      .filter(([key, value]) => !COLUMN_FIELDS.includes(key) && isPrimitive(value)),
  );

  // Sent again on a resend command (resend.service): kept with the rest
  if (Number.isInteger(body.retransmit?.ageS)) {
    data.retransmitAgeS = body.retransmit.ageS;
  }

  if (typeof data.mac === 'string') {
    data.mac = data.mac.toLowerCase().replace(/[:-]/g, '');
  }

  const isBad = integrity === INTEGRITY.BAD;

  let invalidReasonId = INVALID_REASONS.OK;
  let location = null;

  if (isBad) {
    invalidReasonId = INVALID_REASONS.CORRUPTED_FRAME;
  } else if (hasPosition(type)) {
    invalidReasonId = checkLocation(latitude, longitude);

    if (invalidReasonId === INVALID_REASONS.OK
      || invalidReasonId === INVALID_REASONS.WRONG_LOCATION) {
      location = { latitude, longitude };
    }
  }

  const validVoltage = !isBad
    && voltage >= MIN_VOLTAGE
    && voltage <= MAX_VOLTAGE;

  return {
    collarCode: collarId > 0 ? collarId : null,
    type: type ?? null,
    integrity: integrity ?? null,
    raw: body.raw?.toLowerCase() ?? null,
    seq: body.seq ?? null,
    data: Object.keys(data).length > 0 ? data : null,
    recordedAt: body.recordedAt,
    location,
    speed: body.speed,
    altitude: body.altitude,
    satellitesCount: body.satellitesCount,
    // Only meaningful in positions
    hdop: (!type || type === MESSAGE_TYPES.POS) && !isBad ? hdop : null,
    voltage: validVoltage ? voltage : null,
    rssi: body.rssi,
    snr: body.snr,
    crc: body.crc,
    relayId: body.relay?.id ?? null,
    relayRssi: body.relay?.rssi ?? null,
    relaySnr: body.relay?.snr ?? null,
    relayFreqErr: body.relay?.freqErr ?? null,
    relayDelayMs: body.relay?.delayMs ?? null,
    invalidReasonId,
    gatewayId,
  };
}
