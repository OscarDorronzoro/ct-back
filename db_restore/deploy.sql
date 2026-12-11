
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
