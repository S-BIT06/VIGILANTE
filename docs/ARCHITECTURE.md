# SHARIK-LAYLA: Project Architecture (v2.1)

**Night Shift Hackathon (WeMakeDevs × Sonar × Future AGI), Dec 17–23, 2026.**
Team codeforge. Built by Parthivsurya K B with Tirion as the main build tool. Claude Code (planning, prompts, review) and Gemini (the model behind Tirion) are helper tools, listed in the README.
Last updated: Dec 19, 2026.

---

## 1. What we are building

**Every night, SHARIK-LAYLA fixes safe SonarQube issues in a repo with Tirion. It opens a pull request only when the tests pass, the SonarQube quality gate passes, and SonarQube confirms the issue is gone. A human approves every merge in the morning.**

- **The chore:** tech debt (SonarQube code smells) that nobody wants to fix by hand. This is idea #1 from the brief, "Tech debt night crew".
- **Two workers share the work.** If one machine dies, the other takes over from the last pushed commit.
- **Integration level "Best".** Omega agents hand every code change to Tirion. Nothing merges until SonarQube passes it, which branch protection enforces on the target fork.

### Hackathon rules we must meet
- Public repo created during the hackathon, under an open-source license (MIT), with a README and no secrets.
- The README lists every other AI tool used. Tirion is the main build tool.
- The repo is connected to SonarQube Cloud. `main` passes the event's quality gate, which stays unchanged.
- The agents run on Omega (`@future-agi/omega-core`, `-sdk` and `-memory` only, never the `@omega` scope).
- The agents run unattended for at least 6 hours in a row, with a timestamped log in `runs/`. No human input.
- **Pull-the-plug test:** stop it mid-job, restart it, and it resumes from the last saved step without redoing finished work.
- The demo video is 3 minutes or less. No faked logs, no staged demos.

---

## 2. System overview

| Part | Runs on | Job |
|---|---|---|
| Client (npm scripts) | Laptop | `submit`, `start`, `status`, `report`. Doesn't need to stay online |
| Control | VPS 1 | Pre-scan, Planner and Reporter agents, plus PostgreSQL, the only shared state |
| Worker B | VPS 1 | Executor + Verifier, one task at a time |
| Worker A | VPS 2 | Executor + Verifier. **The demo switches off this machine** |
| GitHub target fork | — | One branch and one draft PR per task. CI runs tests and the SonarQube analysis |
| SonarQube Cloud | — | Issue list, branch analysis, quality gate |

Workers run Linux only, because Omega can't run commands on plain Windows. The branch is the shared workspace; a worker's disk never is.

---

## 3. The Omega crew

| Agent | Runs on | When | Job | Uses AI? |
|---|---|---|---|---|
| Pre-scan | Control | Once, on submit | Checks access, tokens, quota, tests on target `main`, Actions, branch protection, Tirion and Vortex on each worker, and workers online. Asks every question **before** the night starts | No |
| Planner | Control | Start of night, then hourly | Fetches open issues, keeps the safe ones, groups them by file, ranks them, and writes one task per file | No |
| Executor | Worker | Per task | Fresh worktree and branch, renders the fix prompt, runs `tirion --prompt`, runs the diff guard, commits, pushes | Yes, through Tirion |
| Verifier | Worker | Per task | Runs the tests, waits for the analysis of the pushed commit, checks the gate and that each issue is gone, opens the PR | No |
| Reporter | Control | End of night | Builds the morning report from the task list | One small call |

The source of truth is the `tasks` row in PostgreSQL. Each task's pipeline (fix → verify → open_pr, with a repair edge) is an Omega workflow whose checkpoints are saved in PostgreSQL (`omega_workflow_runs`, run id `task-<id>`), so any worker on any machine resumes the same run from its last checkpoint (cookbook recipe 39). If a checkpoint and the `tasks` row disagree, the row wins and a `checkpoint_mismatch` event is logged. **Never trust Tirion's own "done".** The Verifier always checks independently.

### Safe issues
An issue is safe only if **all** of these hold:
1. Its rule is on the allowlist in `config/rules.json` and not on the denylist.
2. Its impacts are MAINTAINABILITY only, with severity LOW or MEDIUM. Use the impact API parameters, not the deprecated `types` and `severities`.
3. The file has tests.
4. The developer didn't exclude it at pre-scan.

**Target repo (changed Dec 19): a fork of `caolan/async`** (MIT), JS quality profile "Sonar way extended".
Moment.js was dropped: its CONTRIBUTING.md says the build does *not* transpile, it keeps best-effort IE8 support, and it deliberately keeps `var`. So every planned fix would go against its maintainers' rules.
`async` v3 already uses `const`/`let` (35 files) and arrow functions (58 files), and Babel only converts the module format. So `var` → `let`/`const` matches the project's own style. It has 167 `var` lines in 52 `lib/` files, and 41 `lib/<x>.js` files have a matching `test/<x>.js`.
- Test mapping: `lib/<x>.js` with an existing `test/<x>.js` → `npx mocha test/<x>.js` (`test/mocha.opts` adds `babel-register` and the setup). Any other `lib/**` file (for example `lib/internal/*`) → the full `npx mocha`. Never use `npm test`, which runs `eslint --fix` and rewrites files.
- Allowlist: S3504 (`var` → `let`/`const`). S7773 (`Number.parseInt`/`parseFloat`, never `isNaN`/`isFinite`) and S7781 (`replaceAll`) are allowed only if the import shows them. `async` still documents browser use, so runtime-API rules stay off unless checked.
- Denylist: S3776, S107, S138, S1192, S1172.

---

## 4. A night, step by step (times in IST; the database stores UTC)
1. `npm run submit -- <repo>` runs the Pre-scan, which prints a checklist and collects the answers.
2. `npm run start -- <job>` starts the night. From here on, nobody touches anything.
3. The Planner writes `queued` tasks, one per file, with at most 5 issues each. Extra issues are stored as **deferred** and reported.
4. A worker claims a task atomically and gets a **ticket** (a monotonic fencing token).
5. The Executor creates worktree `fix/task-<id>-t<ticket>` from `origin/main` (or from the last pushed commit after a takeover), then runs Tirion, the diff guard, the commit and the push.
6. CI on the fork runs the tests and the SonarQube branch analysis.
7. The Verifier runs the tests, waits for the analysis of the exact SHA, then checks the gate, that each issue is gone (rule within ±3 lines), and that the file has no new issues.
   - **Pass:** opens a draft PR labelled `sharik-task-<id>`, then marks it ready.
   - **Fail, attempt 1:** gives Tirion one repair try on the same branch, with the first 15 lines of the error.
   - **Fail, attempt 2:** marks the task `needs_human` with a reason.
8. The window runs 11 PM to 7 AM. At the end, the Reporter writes `runs/<date>/report.md`.

---

## 5. Shared task list (PostgreSQL 16)

```sql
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
  claims int NOT NULL DEFAULT 0,          -- every claim by any worker; > 3 => needs_human 'crash_loop'
  branch text, commit text, pr_url text,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  tokens int NOT NULL DEFAULT 0,
  cost_usd numeric(8,4) NOT NULL DEFAULT 0,
  reason text,   -- tests_failed, gate_failed, issue_still_present, diff_guard, crash_loop,
                 -- tirion_skip, empty_diff, unsafe_rule
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, file)
);
CREATE INDEX tasks_claimable ON tasks (job_id, status, alive_until);

CREATE TABLE task_issues (
  task_id bigint REFERENCES tasks(id),     -- NULL when deferred
  job_id bigint NOT NULL REFERENCES jobs(id),
  issue_key text NOT NULL, rule text NOT NULL, rule_name text NOT NULL,
  message text NOT NULL, file text NOT NULL, line int NOT NULL,
  deferred boolean NOT NULL DEFAULT false,
  verified_fixed boolean NOT NULL DEFAULT false,
  UNIQUE (job_id, issue_key)
);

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
```

### Claim (one atomic statement)
```sql
UPDATE tasks t
SET owner = $worker, ticket = nextval('ticket_seq'), claims = claims + 1,
    alive_until = now() + make_interval(secs => $lease), status = 'running', updated_at = now()
WHERE t.id = (
  SELECT tk.id FROM tasks tk JOIN jobs j ON j.id = tk.job_id
  WHERE tk.job_id = $job AND j.status = 'running'
    AND (tk.status = 'queued' OR (tk.status = 'running' AND tk.alive_until < now()))
  ORDER BY tk.id
  FOR UPDATE OF tk SKIP LOCKED
  LIMIT 1)
RETURNING *;
```

### Heartbeat and fenced writes
- The heartbeat runs every **10 s** and extends the lease to **45 s**, always measured with the database's `now()`.
- **Every** task write includes `AND ticket = $mine`. If it updates 0 rows, the worker is "fenced": it logs a `fenced` event, abandons the task, and claims a new one.
- Branch names contain the ticket, so a stale worker can only push to its own old branch. PRs are deduplicated by label.

---

## 6. Failure handling
| Problem | What happens |
|---|---|
| Worker crashes | `systemd` restarts it (`Restart=always`, `KillMode=control-group`, so Tirion's child processes die too). At startup the worker prunes stale worktrees and resumes from the row's `step` |
| Worker machine dies | The lease expires after 45 s. The other worker claims the task with a higher ticket, starts from the last pushed commit, and uses a new branch |
| Died at `fixing` | Redo the fix from the last pushed commit, or `main` |
| Died at `pushed` / `verifying` | Push the same commit to the new branch, then run the Verifier |
| Died at `pr_open` | Find the PR by label. If it exists, mark the task done |
| A task keeps crashing workers | After 3 claims, mark it `needs_human` with reason `crash_loop` |
| Old worker wakes up | Its writes update 0 rows, so it logs `fenced` and drops the task |
| Tirion hangs | 10-minute limit, then kill the whole process group |
| Quota, rate limit or network error | Back off 30 s → 60 s → … up to 15 min. **Does not use an attempt.** Detected by parsing Tirion's JSONL and stderr (`RESOURCE_EXHAUSTED`, 429) |
| Budget reached | Job `stopped` with reason `budget`. Workers finish the current step |
| Takeover | **Never uses an attempt.** Only a judged failure does |

---

## 7. Tirion headless (Executor)
```bash
setsid timeout --kill-after=30s 600 \
  tirion --prompt @"$PROMPT" --format jsonl --prompt-permission-mode fail-on-ask --access <level>
```
- In Node: spawn with `detached: true` and kill with `process.kill(-pid)`. Read the exit code **and** the JSONL `run_outcome` event. Recorded examples are in `test/fixtures/tirion-*.jsonl` and `*.stderr`, and the help text is in `docs/tirion-help/`.
- **Diff guard:** exactly the task's file changed, at most 30 changed lines, and not empty. A reply starting with `SKIP:` → `skipped`.
- `config/tirion-worker-settings.toml` (installed in each worktree as `tirion-settings.toml`; not at the repo root, where it would also restrict the Tirion session that builds this project): allow editing and running tests; deny git push, deleting files and the web. The Executor commits and pushes, not Tirion.
- Run `tirion vortex setup` once per worker. Without it, headless runs silently skip Vortex.

### Fix prompt (`prompts/fix-issue.txt`)
```
Fix SonarQube issues in one file.

File: {file_path}
Issues:
{for each issue}
- Rule {rule_key} - {rule_name}, line {line}: {sonar_message}
{end}

Rules:
- Change only {file_path}. Do not edit other files.
- Make the smallest change that fixes these issues.
- Do not refactor, rename or reformat anything else.
- Do not explore the rest of the repository.
- Run only the tests related to this file: {test_command}
- If a fix is unsafe or unclear, or a line does not have this issue,
  leave that issue alone. If you change nothing at all, reply exactly:
  SKIP: <reason>
```
Repair addition: `Your previous fix failed:\n{first 15 lines of the error}\nFix it with the smallest change.`

---

## 8. Verifier
1. Run the tests in the worktree with an environment **stripped of secrets**.
2. Poll `api/project_analyses/search?project=&branch=` until there's an analysis whose `revision` is the pushed SHA. Check `api/ce/activity` for failed tasks. After 15 minutes, return a retryable error that doesn't use an attempt.
3. `api/qualitygates/project_status?projectKey=&branch=` must be `OK`.
4. `api/issues/search` on the branch: no open issue with the same rule within ±3 lines → set `verified_fixed = true`.
5. No new issues in the file compared with `main`.
6. Create a draft PR with `gh pr create --repo <fork> --base main` and label `sharik-task-<id>`, then mark it ready.

---

## 10. GitHub
- PRs **always** use `--repo <our fork> --base main`, never the upstream project.
- Push through a `GH_TOKEN` credential helper, never a token in the URL.
- Fine-grained token: target fork only, with Contents and Pull requests write.
- At most 1 PR per worker per minute.

PR body template:
```
## Fixes SonarQube issues in `<file>`
- <rule> <rule_name> (line <n>) — <link>

**What changed:** <diff summary>
**Why it's safe:** allowlisted rule; one file; <n> lines changed; no public API change
**Checks:** tests ✅ · quality gate ✅ · issue gone on branch ✅
**Risk:** low · Attempts: <1|2> · Worker: <id> · Ticket: #<n>
Built by Tirion, run by Omega. Needs a human review before merge.
```

---

## 13. Logging
- Every step writes an `events` row and one JSON log line: timestamp, worker, ticket, task.
- A heartbeat log line every 5 minutes. The Reporter exports `runs/<date>/timeline.md`, `events.jsonl` and `report.md`.
- **Redaction:** tokens, keys, webhook URLs and `user:pass@` URLs are masked before anything is written.

## 15. Tech stack
JavaScript ESM with JSDoc and `// @ts-check` on Node 22.18+ · Omega 1.4.2 · Tirion CLI · SonarQube Cloud · PostgreSQL 16 (`pg`) · GitHub via `gh` · `node:test` with lcov coverage · npm scripts · systemd on the VPSs.

## 16. Repository layout
```
src/{agents,control,worker,client,sandbox,shared}/  test/  db/migrations/  prompts/
config/rules.json  scripts/  deploy/{systemd,target-ci}/  runs/  docs/
config/tirion-worker-settings.toml  docker-compose.yml  sonar-project.properties  .github/workflows/
```

## 21. Known limits (stated in the README)
- The control server and database are a single point of failure. Workers pause; nothing is lost.
- Execution is at-least-once. Fenced writes and PR lookup by label prevent duplicate outcomes.
- "Verified fixed" means SonarQube no longer reports the issue on the fix branch. The count on `main` only drops after humans merge.
- Omega can't run commands on plain Windows, so the workers run on Linux.
