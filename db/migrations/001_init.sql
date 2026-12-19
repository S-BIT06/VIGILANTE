-- 001_init.sql: the shared task list (docs/ARCHITECTURE.md section 5).
-- PostgreSQL is the only source of truth for task progress. All times come from now().

-- The migration runner creates this table before applying anything; repeating it here keeps
-- the schema complete when this file is read on its own.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Monotonic fencing token. Every claim takes the next value.
CREATE SEQUENCE ticket_seq;

CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  repo text NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  budget_usd numeric(8,2) NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','stopped','finished')),
  stop_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id bigserial PRIMARY KEY,
  job_id bigint NOT NULL REFERENCES jobs(id),
  type text NOT NULL DEFAULT 'sonar_issue' CHECK (type IN ('sonar_issue')),
  file text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','skipped','needs_human')),
  step text CHECK (step IN ('fixing','pushed','verifying','pr_open')),
  owner text,
  ticket bigint,
  alive_until timestamptz,
  claims int NOT NULL DEFAULT 0,          -- how many times any worker claimed this task
  branch text, commit text, pr_url text,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  tokens int NOT NULL DEFAULT 0,
  cost_usd numeric(8,4) NOT NULL DEFAULT 0,
  -- Allowed values of reason: tests_failed, gate_failed, issue_still_present, diff_guard,
  -- crash_loop, tirion_skip, empty_diff, unsafe_rule.
  reason text,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, file)
);
CREATE INDEX tasks_claimable ON tasks (job_id, status, alive_until);

CREATE TABLE task_issues (
  task_id bigint REFERENCES tasks(id),     -- NULL for deferred issues
  job_id bigint NOT NULL REFERENCES jobs(id),
  issue_key text NOT NULL, rule text NOT NULL, rule_name text NOT NULL,
  message text NOT NULL, file text NOT NULL, line int NOT NULL,
  deferred boolean NOT NULL DEFAULT false, -- issue past the per-task limit (5 by default)
  verified_fixed boolean NOT NULL DEFAULT false,
  UNIQUE (job_id, issue_key)
);
CREATE INDEX task_issues_task ON task_issues (task_id);

CREATE TABLE workers (
  id text PRIMARY KEY, host text NOT NULL, last_seen timestamptz NOT NULL,
  tirion_ok boolean NOT NULL DEFAULT false, vortex_ok boolean NOT NULL DEFAULT false
);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  job_id bigint NOT NULL REFERENCES jobs(id),
  task_id bigint REFERENCES tasks(id),
  worker text, ticket bigint,
  kind text NOT NULL,      -- plan, claim, takeover, push, gate_pass, fenced, pause, ...
  detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_job ON events (job_id, id);
