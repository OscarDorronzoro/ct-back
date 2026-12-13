// Ids loaded by db_restore/to_prod.sql

export const EVENT_TYPES = {
  DIAG: 1,
  BOOT: 2,
  SLEEP: 3,
  WAKE: 4,
  JOIN: 5,
  FIRMWARE_CHANGED: 6,
  OTA_RESULT: 7,
  BATTERY_LOW: 8,
  BATTERY_CRITICAL: 9,
  BATTERY_RECOVERED: 10,
  GPS_FAILURE: 11,
  // Zone changes of a cow (zoneEvents.util), confirmed by two positions in a row
  FIELD_EXIT: 12,
  FIELD_RETURN: 13,
  EXCLUSION_ENTER: 14,
  EXCLUSION_EXIT: 15,
  // Problems reported in the Diag of firmware 4 (DIAG_PROBLEMS)
  RADIO_RECOVERED: 16,
  CONFIG_LOST: 17,
  // Extended message (ext), with its subtype
  EXT_MESSAGE: 18,
  // Fence program (extended messages 2 and 3, fenceMessages.util): the state of the program of the
  // collar, and the exits and returns the collar confirmed
  PROGRAM_STATUS: 19,
  FENCE_EXIT: 20,
  FENCE_RETURN: 21,
};

// Name of each event type, as in event_types (GPS_FAILURE -> gpsFailure)
export const EVENT_TYPE_NAMES = Object.fromEntries(Object.entries(EVENT_TYPES).map(([key, id]) => [
  id,
  key.toLowerCase().replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
]));

// Bits of `problems` in the Diag of firmware 4: problems since the previous Diag (bit n = 2^n)
export const DIAG_PROBLEMS = {
  GPS_NO_DATA: 1, // bit 0: no data on the UART
  GPS_INVALID_DATA: 2, // bit 1
  GPS_NO_FIX: 4, // bit 2: a GPS window with no fix (informational)
  GPS_TIME_REJECTED: 8, // bit 3 (informational)
  RADIO_RECONFIGURED: 16, // bit 4
  CONFIG_LOST: 32, // bit 5: factory values
};

// Whether the bitmask has any of these bits
// eslint-disable-next-line no-bitwise -- a bitmask of the collar protocol
export const hasAnyBit = (mask, bits) => (mask & bits) !== 0;

export const INVALID_REASONS = {
  OK: 0,
  OUT_OF_RANGE: 1,
  WRONG_LOCATION: 2,
  GPS_UNINITIALIZED: 3,
  IMPOSSIBLE_MOVEMENT: 6, // 6..11, depending on time and distance
  UNKNOWN_COLLAR: 20,
  CORRUPTED_FRAME: 21,
  REPEATED_POSITION: 22,
  UNKNOWN_TYPE: 23,
  // The same transmission, already received (by another gateway, or a gateway retrying its POST)
  DUPLICATE_RECEPTION: 24,
};

// Message types decoded by the gateway. null = gateway firmware before message types (position)
export const MESSAGE_TYPES = {
  POS: 'pos',
  SLEEP: 'sleep',
  BOOT: 'boot',
  DIAG: 'diag',
  ACK: 'ack',
  JOIN: 'join',
  OTA: 'ota',
  EXT: 'ext',
  UNKNOWN: 'unknown',
};

export const INTEGRITY = {
  OK: 'ok',
  REPAIRED: 'repaired',
  BAD: 'bad',
  NONE: 'none',
};

// Command types that can be requested from the API. assignCode is created by the system (join).
export const COMMAND_TYPES = [
  'params', 'resetParams', 'diag', 'reboot', 'zone', 'zoneClear', 'ota', 'otaCancel',
];

// Results reported by the gateway for each command target
// gatewayUnsupported: the gateway can't run it (an OTA in a gateway without it)
export const COMMAND_RESULTS = [
  'ok', 'duplicate', 'badParams', 'unsupported', 'noAnswer', 'canceled', 'gatewayUnsupported',
];

// The collar got the command and answered it (the rest: the gateway couldn't deliver it, or
// dropped it)
export const ANSWERED_RESULTS = ['ok', 'duplicate', 'badParams', 'unsupported'];

// Reported by a gateway that dropped a command, not results: the command goes back to pending, to
// be handed again in a poll. queueFull: its queue was full. collarNotHeard: it stopped hearing the
// collar before delivering it.
export const REQUEUE_RESULTS = ['queueFull', 'collarNotHeard'];

// Served only by a gateway with supports_ota (the gateway_32): it downloads a file from the server
// (the firmware, the fence program) and serves it to the collar over WiFi
export const GATEWAY_32_COMMANDS = ['ota', 'program'];

// Zone slots in the collar
export const ZONE_SLOTS = 4;
