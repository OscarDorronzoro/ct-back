-- Machine learning (ctml, ../ctml): behavior and activity anomalies of each cow and day --------------------
-- Written by the daily cron of ctml, which recomputes all the history in each run. The backend only
-- reads them (explorer, card of the cow). New tables only: nothing to undo when going back to v1.1.0.

CREATE TABLE dw.fact_behavior_daily (
  date_key date NOT NULL,
  cow_id integer NOT NULL,
  resting_min real NOT NULL,
  grazing_min real NOT NULL,
  walking_min real NOT NULL,
  observed_min real NOT NULL,
  PRIMARY KEY (date_key, cow_id)
);

COMMENT ON TABLE dw.fact_behavior_daily IS 'Minutes of each behavior per cow and farm day, from a hidden Markov model over the steps and turns';
COMMENT ON COLUMN dw.fact_behavior_daily.observed_min IS 'Minutes with a known track (gaps over 2 h are not observed)';

CREATE TABLE dw.fact_activity_anomaly (
  date_key date NOT NULL,
  cow_id integer NOT NULL,
  score real NOT NULL,
  is_anomaly boolean NOT NULL,
  reasons jsonb NOT NULL,
  PRIMARY KEY (date_key, cow_id)
);

COMMENT ON TABLE dw.fact_activity_anomaly IS 'Complete days of each cow compared with its own history; only days with enough history';
COMMENT ON COLUMN dw.fact_activity_anomaly.score IS 'Isolation Forest: higher is more unusual';
COMMENT ON COLUMN dw.fact_activity_anomaly.reasons IS '[{feature, direction: high|low, z}] of the measures that deviate';

CREATE TABLE dw.ml_runs (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamp with time zone NOT NULL,
  finished_at timestamp with time zone NOT NULL,
  stats jsonb,
  error character varying
);

GRANT SELECT, INSERT, UPDATE, DELETE ON dw.fact_behavior_daily, dw.fact_activity_anomaly, dw.ml_runs TO ctapp;
