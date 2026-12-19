-- Omega workflow checkpoints and the durable tool journal (docs/ARCHITECTURE.md sections 3 and 6).
--
-- omega_workflow_runs has the exact shape PostgresWorkflowRunStore (@future-agi/omega-core 1.4.2)
-- reads and writes. It is created here, not lazily by the store (createTable: false): a migration
-- runs once under an advisory lock, while lazy creation would make every worker race to run DDL at
-- its first checkpoint and would need DDL rights at run time.
--
-- One row per task, id 'task-<tasks.id>': any worker that claims the task resumes the same run.
-- The tasks row stays the source of truth; a checkpoint that disagrees with it is discarded.
CREATE TABLE omega_workflow_runs (
  id text PRIMARY KEY,
  status text NOT NULL,
  created_at text NOT NULL,
  record jsonb NOT NULL
);
CREATE INDEX omega_workflow_runs_status_idx ON omega_workflow_runs (status, created_at);

-- Omega's tool journal (OmegaDurableTaskJournalStore) for the workflow's tool nodes. 1.4.2 ships
-- in-memory, file and SQLite stores only, so src/worker/toolJournal.js implements the same
-- interface on this table.
CREATE TABLE omega_tool_journal (
  idempotency_key text PRIMARY KEY,
  task_id text NOT NULL,
  record jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX omega_tool_journal_task_idx ON omega_tool_journal (task_id);
