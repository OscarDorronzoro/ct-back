
-- Collar events of firmware 4 ---------------------------------------------------------------------------------
-- Problems reported in its Diag (radio reconfigured, settings lost) and the extended messages (ext).

INSERT INTO event_types (id, name) OVERRIDING SYSTEM VALUE VALUES
  (16, 'radioRecovered'),
  (17, 'configLost'),
  (18, 'extMessage');

SELECT setval(pg_get_serial_sequence('event_types', 'id'), (SELECT max(id) FROM event_types));
