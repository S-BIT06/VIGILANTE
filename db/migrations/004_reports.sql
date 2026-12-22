-- The morning report (docs/ARCHITECTURE.md sections 3 and 13).
--
-- report_runs holds one row per job. The control process claims the row before it writes the
-- report of a stopped job, so a second control process, or a restart in between, never writes it
-- twice. Like plan_runs, the key lives in PostgreSQL and needs no local state.
CREATE TABLE report_runs (
  job_id bigint PRIMARY KEY REFERENCES jobs(id),
  claimed_at timestamptz NOT NULL DEFAULT now()
);
