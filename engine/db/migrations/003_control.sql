-- Control side (docs/ARCHITECTURE.md sections 3, 4 and 6).
--
-- 1. A job now waits as 'submitted' after the Pre-scan, until `npm run start` makes it 'running'.
--    'pending' stays valid for rows written by earlier versions.
-- 2. plan_runs holds one row per job and hour. The control process claims the row before it runs
--    the Planner, so a second wake-up inside the same hour (or a second control process) finds the
--    row and does nothing. The key lives in PostgreSQL, so a restart needs no local state.
ALTER TABLE jobs DROP CONSTRAINT jobs_status_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_status_check
  CHECK (status IN ('pending','submitted','running','stopped','finished'));

CREATE TABLE plan_runs (
  job_id bigint NOT NULL REFERENCES jobs(id),
  hour_start timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, hour_start)
);
