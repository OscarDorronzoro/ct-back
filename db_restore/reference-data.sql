-- Reference data of v2.1.0: what a new database needs besides schema.sql (the dump is schema only).
-- New database: schema.sql, then this file, then deploy.sql (which adds the rows of later versions).

INSERT INTO event_types (id, name) OVERRIDING SYSTEM VALUE VALUES
  (1, 'diag'),
  (2, 'boot'),
  (3, 'sleep'),
  (4, 'wake'),
  (5, 'join'),
  (6, 'firmwareChanged'),
  (7, 'otaResult'),
  (8, 'batteryLow'),
  (9, 'batteryCritical'),
  (10, 'batteryRecovered'),
  (11, 'gpsFailure'),
  (12, 'fieldExit'),
  (13, 'fieldReturn'),
  (14, 'exclusionEnter'),
  (15, 'exclusionExit'),
  (16, 'radioRecovered'),
  (17, 'configLost'),
  (18, 'extMessage'),
  (19, 'programStatus'),
  (20, 'fenceExit'),
  (21, 'fenceReturn');

INSERT INTO zone_types (id, name) OVERRIDING SYSTEM VALUE VALUES
  (1, 'general'),
  (2, 'potrero'),
  (3, 'corral'),
  (4, 'tambo'),
  (5, 'aguada'),
  (6, 'exclusion'),
  (7, 'manga');

INSERT INTO invalid_reasons (id, description) OVERRIDING SYSTEM VALUE VALUES
  (0, 'OK'),
  (1, 'Latitude or longitude out of range'),
  (2, 'Wrong location, although within valid range. Tx issue'),
  (3, 'GPS uninitialized, not getting fix'),
  (4, 'Invalidated by user'),
  (5, 'CRC check fails'),
  (6, 'Impossible movement'),
  (7, 'Impossible movement (> 2400 m in < 1 h)'),
  (8, 'Impossible movement (> 1700 m in < 40 min)'),
  (9, 'Impossible movement (> 1100 m in < 15 min)'),
  (10, 'Impossible movement (> 800 m in < 5 min)'),
  (11, 'Impossible movement (> 600 m in < 3 min)'),
  (20, 'Unknown collar'),
  (21, 'Corrupted frame, not repairable'),
  (22, 'Repeated position, no new GPS fix'),
  (23, 'Unknown message type');

-- Cattle categories, in order of the life of the animal for each sex
INSERT INTO categories (id, name, sex) OVERRIDING SYSTEM VALUE VALUES
  (1, 'Ternera', 'female'),
  (2, 'Vaquillona', 'female'),
  (3, 'Vaca', 'female'),
  (4, 'Ternero', 'male'),
  (5, 'Novillito', 'male'),
  (6, 'Novillo', 'male'),
  (7, 'Torito', 'male'),
  (8, 'Toro', 'male');

-- Common products to start with. Reference withdrawal days (meat, milk) from usual labels: the
-- veterinarian checks them against the label of the brand used.
INSERT INTO products (name, type, meat_withdrawal_days, milk_withdrawal_days) VALUES
  ('Vacuna antiaftosa', 'vaccine', 21, 0),
  ('Vacuna brucelosis (cepa 19)', 'vaccine', 21, 0),
  ('Vacuna clostridial polivalente (mancha, gangrena, enterotoxemia)', 'vaccine', 21, 0),
  ('Vacuna reproductiva (IBR, DVB, leptospirosis)', 'vaccine', 21, 0),
  ('Vacuna carbunclo bacteridiano', 'vaccine', 42, 0),
  ('Vacuna queratoconjuntivitis', 'vaccine', 21, 0),
  ('Ivermectina 1% inyectable (no usar en lactancia)', 'antiparasitic', 35, 0),
  ('Doramectina 1% inyectable (no usar en lactancia)', 'antiparasitic', 35, 0),
  ('Eprinomectina 0,5% pour-on', 'antiparasitic', 0, 0),
  ('Albendazol oral (no usar en lactancia)', 'antiparasitic', 27, 0),
  ('Levamisol inyectable (no usar en lactancia)', 'antiparasitic', 7, 0),
  ('Oxitetraciclina LA 20% (no usar en lactancia)', 'drug', 28, 0),
  ('Penicilina G procaínica', 'drug', 14, 2),
  ('Florfenicol (no usar en lactancia)', 'drug', 28, 0),
  ('Flunixin meglumina', 'drug', 4, 2),
  ('Tilosina 20% (no usar en lactancia)', 'drug', 21, 0),
  ('Oxitocina', 'drug', 0, 0);

-- Last event already handled by the notifications (one row): a new database has none
INSERT INTO notification_cursor (last_event_id) VALUES (0);

-- The identity columns continue after the ids above
SELECT setval(pg_get_serial_sequence('event_types', 'id'), (SELECT max(id) FROM event_types));
SELECT setval(pg_get_serial_sequence('zone_types', 'id'), (SELECT max(id) FROM zone_types));
SELECT setval(pg_get_serial_sequence('invalid_reasons', 'id'), (SELECT max(id) FROM invalid_reasons));
SELECT setval(pg_get_serial_sequence('categories', 'id'), (SELECT max(id) FROM categories));

-- Privileges of the app user. schema.sql is dumped without privileges, so a new database gets them
-- here; tables added later by deploy.sql grant their own.
GRANT USAGE ON SCHEMA public, dw TO ctapp;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, dw TO ctapp;
ALTER DEFAULT PRIVILEGES IN SCHEMA dw GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ctapp;
-- As in production: a published version of a fence program is never changed
REVOKE UPDATE ON fence_program_versions FROM ctapp;
