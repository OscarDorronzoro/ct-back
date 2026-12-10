-- Duplicate receptions -----------------------------------------------------------------------------------------
-- The same transmission heard by more than one gateway (or sent again by a gateway): stored, not processed.

INSERT INTO invalid_reasons (id, description) OVERRIDING SYSTEM VALUE VALUES
  (24, 'Duplicate reception, already received by another gateway');

SELECT setval(pg_get_serial_sequence('invalid_reasons', 'id'), (SELECT max(id) FROM invalid_reasons));

-- Commands for every collar, through the gateway that hears it ----------------------------------------------
-- Gateways report the free space of their command queue (queueFree), on each message and in a poll when they
-- have posted nothing for a while. Only some gateways can serve an OTA update (the gateway_32).

ALTER TABLE gateways
  ADD COLUMN supports_ota boolean NOT NULL DEFAULT false,
  ADD COLUMN queue_free smallint,
  ADD COLUMN queue_free_at timestamp with time zone;
COMMENT ON COLUMN gateways.queue_free IS 'Free frames in its command queue, as last reported';

-- The gateway_32 (id 2 in production) serves the firmware to the collars over WiFi; the ESP8266 (id 1) doesn't
UPDATE gateways SET supports_ota = true WHERE id = 2;

-- The gateway reports a command it can't run (an OTA in a gateway without it)
ALTER TABLE command_targets ALTER COLUMN result TYPE character varying(20);
ALTER TABLE command_targets DROP CONSTRAINT command_targets_result_check;
ALTER TABLE command_targets ADD CONSTRAINT command_targets_result_check CHECK (result IN (
  'ok', 'duplicate', 'badParams', 'unsupported', 'noAnswer', 'canceled', 'gatewayUnsupported'
));

-- Commands moved to another gateway ----------------------------------------------------------------------------
-- A command handed to a gateway that stopped hearing the collar goes to another one; the previous gateway gets it
-- in its cancel list until it confirms it dropped it.

CREATE TABLE command_recalls (
  command_target_id bigint NOT NULL REFERENCES command_targets(id) ON DELETE CASCADE,
  gateway_id integer NOT NULL REFERENCES gateways(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (command_target_id, gateway_id)
);
COMMENT ON TABLE command_recalls IS 'Commands a gateway must drop from its queue: they were moved to another gateway';

GRANT SELECT, INSERT, DELETE ON command_recalls TO ctapp;
