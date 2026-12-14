
-- Messages relayed by a repeater --------------------------------------------------------------------------------
-- A repeater (no access to the server) forwards the frames of the collars; a gateway hears the forward and posts it
-- with the reception of the repeater. Null when the gateway heard the collar directly.

ALTER TABLE raw_rf_messages
  ADD COLUMN relay_id smallint,
  ADD COLUMN relay_rssi real,
  ADD COLUMN relay_snr real,
  ADD COLUMN relay_freq_err real,
  ADD COLUMN relay_delay_ms integer;
COMMENT ON COLUMN raw_rf_messages.relay_id IS 'Repeater that forwarded the frame (1..255); null if heard directly';
COMMENT ON COLUMN raw_rf_messages.relay_rssi IS 'How the repeater heard the collar (rssi, snr: how the gateway heard the repeater)';
COMMENT ON COLUMN raw_rf_messages.relay_snr IS 'How the repeater heard the collar (rssi, snr: how the gateway heard the repeater)';
COMMENT ON COLUMN raw_rf_messages.relay_freq_err IS 'Frequency error of the collar seen by the repeater, Hz';
COMMENT ON COLUMN raw_rf_messages.relay_delay_ms IS 'Delay of the forward (recorded_at already discounts it)';

-- Fence programs (firmware 6 of the collar) ---------------------------------------------------------------------
-- The program of a group of cows: its zones, fences (sets of zones) and the rules that say which fence holds at each
-- moment. The draft is edited; each publication is a new immutable version, with the binary file the collars load
-- (served to the gateway_32). The id of the group is the group of the file (1..255).

CREATE TABLE fence_programs (
  group_id integer PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  draft jsonb NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_by integer REFERENCES users(id)
);
COMMENT ON TABLE fence_programs IS 'Draft of the fence program of a group of cows (fences, rules, time zone)';

CREATE TABLE fence_program_versions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id integer NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 65535),
  definition jsonb NOT NULL,
  file bytea NOT NULL,
  size integer NOT NULL,
  sha256 character(64) NOT NULL,
  published_at timestamp with time zone NOT NULL DEFAULT now(),
  published_by integer REFERENCES users(id),
  UNIQUE (group_id, version)
);
COMMENT ON TABLE fence_program_versions IS 'Published versions of a fence program: the file of the collars, immutable';
COMMENT ON COLUMN fence_program_versions.definition IS 'What was published: zones (with their ids and points), fences and rules, by their index in the file';

GRANT SELECT, INSERT, UPDATE, DELETE ON fence_programs TO ctapp;
GRANT SELECT, INSERT, DELETE ON fence_program_versions TO ctapp;

-- The server sends the program to the collars (program) and asks them for the frames no gateway got (resend)
ALTER TABLE commands DROP CONSTRAINT commands_type_check;
ALTER TABLE commands ADD CONSTRAINT commands_type_check CHECK (type IN (
  'params', 'resetParams', 'diag', 'reboot', 'zone', 'zoneClear', 'ota', 'otaCancel', 'assignCode', 'program', 'resend'
));

-- Reported by the collar in extended messages: the state of its program (2) and its fence exits and returns (3)
INSERT INTO event_types (id, name) OVERRIDING SYSTEM VALUE VALUES
  (19, 'programStatus'),
  (20, 'fenceExit'),
  (21, 'fenceReturn');

SELECT setval(pg_get_serial_sequence('event_types', 'id'), (SELECT max(id) FROM event_types));

-- Birth date of the cows as a calendar date ----------------------------------------------------------------------
-- It was a timestamp at midnight UTC of the chosen day: read in the time zone of the field (UTC-3) it was the day
-- before. The stored midnight is the chosen day, so the cast keeps it.
ALTER TABLE cows ALTER COLUMN birth_date TYPE date USING birth_date::date;
