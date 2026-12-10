
-- Collar events of firmware 4 ---------------------------------------------------------------------------------
-- Problems reported in its Diag (radio reconfigured, settings lost) and the extended messages (ext).

INSERT INTO event_types (id, name) OVERRIDING SYSTEM VALUE VALUES
  (16, 'radioRecovered'),
  (17, 'configLost'),
  (18, 'extMessage');

SELECT setval(pg_get_serial_sequence('event_types', 'id'), (SELECT max(id) FROM event_types));

-- Duplicate receptions -----------------------------------------------------------------------------------------
-- The same transmission heard by more than one gateway (or sent again by a gateway): stored, not processed.

INSERT INTO invalid_reasons (id, description) OVERRIDING SYSTEM VALUE VALUES
  (24, 'Duplicate reception, already received by another gateway');

SELECT setval(pg_get_serial_sequence('invalid_reasons', 'id'), (SELECT max(id) FROM invalid_reasons));
