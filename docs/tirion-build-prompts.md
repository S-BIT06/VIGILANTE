# SHARIK-LAYLA: Tirion build prompts

**Night Shift Hackathon, Dec 17–23, 2026.** These are the prompts you paste into Tirion to build the project. They follow `docs/ARCHITECTURE.md` (v2) with these review fixes:

- A `claims` counter that stops a task from crashing workers forever (`crash_loop`).
- Issues past 5 per file are kept as "deferred" and reported, not silently dropped.
- Stale worktrees are pruned at worker startup.
- A takeover never uses up an attempt.
- Coverage runs in CI from the first prompt.
- The rule allowlist waits on a Moment.js browser-support check.

Last updated: Dec 19, 2026

---

## How to use this file

1. **One prompt per Tirion session.** Start a fresh session (`tirion`, in the repo root) for each prompt.
2. **Plan, then build.** Paste the **Shared preamble** and then the prompt in **Plan** mode. Read the plan and correct it, then switch to **Build** mode and say "Build the plan."
3. **Check it yourself.** Run the **Done when** checks before you commit. Never trust Tirion's own "done".
4. **Ship it through a PR.** Use a branch called `build/p<N>-<name>`, then open a PR, wait for SonarQube to go green, and merge. Note the Tirion session ID in the PR description; it's proof for the "built with Tirion" score.
5. **If a prompt runs more than 2 hours over,** stop and ask Claude Code what to cut. Don't skip sleep.
6. **Record your screen** during at least Prompts 1, 4 and 6. The demo needs "Tirion building the project".

### Timetable

| Prompt | What | When |
|---|---|---|
| 0 | Setup (you, not Tirion) | Sat Dec 19, now |
| 1 | Foundation: config, logger, CI, coverage | Sat Dec 19 |
| 2 | Task list: PostgreSQL, claims, fencing | Sat night / Sun morning |
| 3 | Planner + SonarQube client | Sun Dec 20 |
| 4 | Executor: Tirion runner + diff guard | Sun Dec 20 |
| — | **Insurance 6-hour run** (one worker, tests-only Verifier) | **Sun 11 PM** |
| 5 | Verifier: tests, gate, issue gone, PR | Mon Dec 21 |
| 6 | Worker loop: Omega wiring, heartbeat, resume, takeover | Mon Dec 21 |
| 7 | Pre-scan, Reporter, CLI, systemd, chaos (written Monday) | Mon Dec 21 |

> **The insurance run (Sunday night):** after Prompt 4, run one worker on VM 1 with a Verifier that only runs tests and pushes branches (no PRs). If it runs 6 hours untouched, you already have a qualifying log. Monday's full run is then an upgrade, not your only chance.

---

## Prompt 0: Setup (you do this by hand)

Do this before any Tirion prompt.

**Accounts and secrets**
- [ ] Revoke any SonarQube, GitHub or Gemini token that was ever pasted into a file or shared by someone else, then make new ones in **your** accounts.
- [ ] Register on WeMakeDevs under team codeforge. Star `github.com/future-agi/omega`.
- [ ] Ask on the WeMakeDevs Discord: "Does a `systemd` timer that kills a worker process count as unattended?" Do it today.

**New repo (SHA-1)**
The current repo is SHA-256 (`git rev-parse --show-object-format` returns `sha256`). Start fresh:
```bash
mkdir ~/sharik-layla && cd ~/sharik-layla && git init --object-format=sha1 -b main
# Copy (not the history) from the old repo's phase-1 branch:
#   package.json package-lock.json src/ test/ .gitignore .npmrc docker-compose.yml
#   sonar-project.properties .env.example LICENSE README.md runs/.gitkeep
#   docs/tirion-build-prompts.md  docs/ARCHITECTURE.md (v2 plan, builder = you)
```
- [ ] `package.json` sets `"license": "UNLICENSED"`. Change it to `"MIT"` to match `LICENSE`, because the rules require an open-source license.
- [ ] Create a public GitHub repo, push `main`, and turn on secret scanning, push protection and auto-delete of merged branches.
- [ ] Import it into SonarQube Cloud. Leave the event's quality gate **unchanged**, and write down its conditions (coverage %, duplication).
- [ ] Branch protection on `main`: PR required, SonarQube check required, 0 approvals.

**Target fork**
- [ ] Fork `moment/moment` and turn Actions on in the fork.
- [ ] Import it into SonarQube Cloud, set the JS quality profile to **"Sonar way extended"**, and run an analysis. Write down the real count of S3504 / S7773 / S7781 issues.
- [ ] **Browser-support check, which decides the allowlist.** In the fork, look at `package.json` and `Gruntfile.js` to see whether the build transpiles to ES5 (Babel or similar).
  - `let`/`const` (S3504) is syntax, so it's safe **only if** the build transpiles it.
  - `Number.parseInt` (S7773) and `replaceAll` (S7781) are runtime APIs that a transpiler does not fix. If Moment still promises old browsers, leave them **off** and explain why in the README.
  - Put the result in `config/rules.json` during Prompt 3.
- [ ] Branch protection on the fork's `main`: PR required, SonarQube check required.

**Tirion on your machine (WSL / Linux)**
- [ ] `tirion vortex setup`, `tirion vortex status`, `tirion doctor --linux-sandbox`.
- [ ] Capture one real headless run for the test fixtures:
  ```bash
  tirion --prompt @/tmp/p.txt --format jsonl --prompt-permission-mode fail-on-ask \
    > test/fixtures/tirion-sample.jsonl 2> test/fixtures/tirion-sample.stderr
  ```
  Also capture one **failing** run (for example with a bad model key) as `tirion-quota.jsonl` and `tirion-quota.stderr`. The Executor's quota detection is built from real output, not guesses.
- [ ] Save `tirion help headless`, `tirion help permissions` and `tirion help permission-rules` into `docs/tirion-help/*.txt`. Tirion reads them in Prompt 4.

**Omega reference**
- [ ] `git clone --depth 1 https://github.com/future-agi/omega ../omega-ref`. Prompts point Tirion at cookbook recipes **39** (crash-safe workflow), **41** (nightly scheduled agent) and **52** (a coding agent as a worker) in `.omega-ref/`.

---

## Shared preamble (paste at the top of every prompt)

```
You are building SHARIK-LAYLA for the Night Shift hackathon. Read these first:
- docs/ARCHITECTURE.md (the design; follow it, ask before deviating)
- package.json, src/, test/ (existing Omega scaffold: defineHarness, defineAgentProcess)

Project rules:
- JavaScript ESM, Node.js 22.18+, `// @ts-check` and JSDoc types in every file. No TypeScript build.
- Omega packages are ONLY @future-agi/omega-core, @future-agi/omega-sdk, @future-agi/omega-memory (pinned 1.4.2).
  Never install anything from the @omega scope.
- Tests use node:test and node:assert/strict, in test/, named <module>.test.js. Every new
  module gets tests; aim for 85%+ line coverage on new code (the SonarQube gate checks it).
- No new dependencies unless the prompt names them. Prefer Node built-ins (fetch, child_process, fs).
- No secrets in code, tests, fixtures or logs. Read config only through src/shared/config.js.
- No `NOSONAR`, no disabled rules, no skipped tests to make checks pass.
- Small functions, early returns, no cleverness. The code will be judged as "would a real team run this".
- When done: run `npm test` and `npm run coverage`, show the results, and list every file you changed.
```

---

## Prompt 1: Foundation

```
Task: build the shared foundation every later module uses. Keep the existing greeter agent and its tests working.

1. src/shared/config.js
   - loadConfig(env = process.env) returns a frozen object, validated. Fields:
     databaseUrl, workerId, jobWindowTz ('Asia/Kolkata'), heartbeatMs (10000), leaseSeconds (45),
     tirionTimeoutSec (600), maxAttempts (2), maxClaims (3), maxIssuesPerTask (5), maxDiffLines (30),
     sonar: { hostUrl, token, organization, targetProjectKey },
     github: { token, targetRepo (owner/name), botName, botEmail },
     model: { budgetUsd }, runsDir ('runs').
   - Missing required values throw one error that lists ALL missing names (never their values).
   - Each process passes a "role" ('control' | 'worker') so only the fields that role needs are required.

2. src/shared/redact.js
   - redact(text): masks GitHub tokens (ghp_, github_pat_, gho_), SonarQube tokens (squ_, sqp_, sqa_),
     Google API keys (AIza...), Bearer tokens, Discord webhook URLs, any `scheme://user:pass@host`
     credentials, and any value of a known secret from config (exact-match list passed in).
   - Replace with `[REDACTED]`. Tests for every pattern, plus a test that normal text is unchanged.

3. src/shared/logger.js
   - createLogger({ component, workerId, stream, secrets }) returns { info, warn, error, child(fields) }.
   - One JSON object per line: { at (ISO UTC), level, component, worker, msg, ...fields }.
     Every line goes through redact() before writing. Errors log message + first 15 stack lines.
   - child() adds fixed fields such as task and ticket.

4. src/shared/time.js
   - formatIst(date) -> "11:05 PM" style text in Asia/Kolkata, for reports only. The database stays UTC.

5. CI: .github/workflows/ci.yml
   - On push and pull_request: Node 22.x, npm ci, npm run coverage, then the SonarQube Cloud scan
     (SonarSource/sonarqube-scan-action, SONAR_TOKEN secret) reading coverage/lcov.info.
   - Leave room for a postgres service container (Prompt 2 adds it).

6. Housekeeping
   - .gitignore ignores *.log everywhere; un-ignore run logs with `!runs/**` so runs/ is committed.
   - .env.example: replace the old coordinator fields with the fields from config.js, values as
     placeholders like `changeme`. Comment each one.
   - package.json scripts: keep test and coverage; add "lint:secrets" that greps the repo for the
     token patterns from redact.js and fails if any are found outside test/fixtures/redact-*.txt.

Done when: npm test passes, npm run coverage writes coverage/lcov.info, the greeter tests still pass,
and redact tests cover every pattern.
```

**Done when (you check):** the CI run is green on the PR, SonarQube shows coverage (not 0%), and `npm run lint:secrets` passes.

---

## Prompt 2: Task list (PostgreSQL, claims, fencing)

```
Task: the shared task list. PostgreSQL is the only source of truth for task progress (ARCHITECTURE.md §5).
Dependency allowed: `pg` (node-postgres). Local database: `docker compose up -d postgres` (already in docker-compose.yml).

1. db/migrations/001_init.sql — the §5 schema, with these changes:
   - tasks gets `claims int NOT NULL DEFAULT 0` (how many times any worker claimed it).
   - tasks.reason allowed values documented in a comment: tests_failed, gate_failed,
     issue_still_present, diff_guard, crash_loop, tirion_skip, empty_diff, unsafe_rule.
   - task_issues gets `deferred boolean NOT NULL DEFAULT false` (issues past the 5-per-task limit;
     task_id may be NULL for them).
   - A schema_migrations table.
2. src/shared/migrate.js + `npm run migrate`: applies db/migrations/*.sql in order, each in a
   transaction, once only.
3. src/shared/db.js — exports functions, each one SQL statement, all times from the database now():
   - claimTask(pool, { jobId, workerId, leaseSeconds }) — the §5 claim statement, plus:
     `claims = claims + 1`, and only for jobs whose status = 'running'. Returns the row or null.
     The row tells the caller whether it is a takeover (step was not null before the claim).
   - heartbeat(pool, { taskId, ticket, workerId, leaseSeconds }) — extends alive_until only
     WHERE id AND ticket match; also upserts workers.last_seen. Returns true/false.
   - fencedUpdate(pool, { taskId, ticket, fields }) — UPDATE ... WHERE id = $1 AND ticket = $2,
     sets updated_at = now(). Whitelist of updatable columns; anything else throws.
     Returns true if 1 row updated, false if fenced (0 rows).
   - recordEvent(pool, { jobId, taskId, worker, ticket, kind, detail }).
   - insertTasks(pool, jobId, tasksWithIssues) — inserts tasks + task_issues with
     ON CONFLICT DO NOTHING on the unique keys; returns counts of new vs already-known.
   - getJob, setJobStatus, listTasks(jobId).
   - A crash-loop helper: after a claim, if claims > maxClaims, the caller calls
     fencedUpdate(status 'needs_human', reason 'crash_loop').
4. Tests in test/db.test.js run against a real PostgreSQL from DATABASE_URL (skip the file with a clear
   message only if DATABASE_URL is unset; CI always sets it). Each test uses its own job row. Must cover:
   - two concurrent claimTask calls never return the same task (Promise.all, 20 tasks, 2 claimers);
   - an expired lease is claimable again and the new ticket is higher;
   - fencedUpdate with an old ticket returns false and changes nothing;
   - heartbeat with an old ticket returns false;
   - claims increments on every claim; a stopped job's tasks cannot be claimed;
   - insertTasks twice inserts nothing the second time.
5. CI: add a postgres:16 service container and run `npm run migrate` before the tests.

Done when: all db tests pass locally and in CI, and the concurrent-claim test passes 10 runs in a row
(add a loop script `npm run test:claims-stress`).
```

**Done when (you check):** run `npm run test:claims-stress` yourself. Then kill a `psql` session holding a claim and confirm the lease expires after about 45 s.

---

## Prompt 3: Planner + SonarQube client

```
Task: the Planner agent and a SonarQube Cloud client (ARCHITECTURE.md §3 "Safe issues", §11).

1. config/rules.json:
   { "allow": ["S3504"], "deny": ["S3776","S107","S138","S1192","S1172"],
     "needsHuman": { "S7773": ["isNaN","isFinite"] } }
   Rules are stored as bare keys; the client adds the "javascript:" prefix.
2. src/shared/sonar.js — small fetch-based client (token as Bearer, never in the URL):
   - searchIssues({ projectKey, branch?, rules?, components?, resolved:false }) with paging
     (p/ps, ps=500) until all pages are read. Use the impact parameters
     (impactSoftwareQualities, impactSeverities); do not use the deprecated types/severities.
   - getRule(key) -> { name } (cache per run).
   - projectAnalyses({ projectKey, branch }), qualityGateStatus({ projectKey, branch }),
     ceActivity({ component }).
   - Retries on 429/5xx with backoff (1s, 2s, 4s, max 5 tries); any other error throws with
     status + endpoint (no token).
   - Tests use a fake fetch with recorded responses in test/fixtures/sonar/*.json.
3. src/control/safety.js — isSafe(issue, { rules, testsExist, excluded }) returns
   { safe: true } or { safe: false, reason }. All of §3's four checks. MAINTAINABILITY-only impact,
   LOW/MEDIUM severity. S7773 messages mentioning isNaN/isFinite -> reason 'unsafe_rule'.
4. src/control/testMap.js — for the target repo (caolan/async fork):
   lib/<x>.js with an existing test/<x>.js -> { exists: true, command: "npx mocha test/<x>.js" }
   any other lib/** file -> { exists: true, command: "npx mocha" } (full suite); files outside lib/ -> exists: false.
   NEVER use `npm test` in the target (it runs eslint --fix and rewrites files). Keep it a table-driven
   function so another repo can be added; take the repo checkout dir as input and check files exist.
5. src/control/planner.js — plan({ db, sonar, job, rules, repoDir }):
   - fetch open issues, filter with isSafe, group by file, sort by issue count desc then path,
   - first 5 issues of a file -> the task; the rest -> task_issues with deferred = true,
   - insertTasks; recordEvent 'plan' with counts { found, safe, tasks, deferred, unsafeByReason }.
   - Pure logic (filter/group/rank) is separate from I/O so it is unit-tested without a database.
6. Wire the planner as an Omega agent process (defineAgentProcess, clear duty text, scopes) the same
   way the existing greeter in src/agents/ is wired, plus `npm run plan -- --job <id>` (src/control/planCli.js)
   that loads config (role 'control'), builds deps and runs it once. The hourly schedule comes in Prompt 7;
   .omega-ref/41-nightly-scheduled-agent/ shows Omega's pattern for it — read it, do not implement it now.

Done when: unit tests pass; running `npm run plan -- --job <id>` against the real async fork prints
the counts and the tasks appear in PostgreSQL; running it twice adds nothing.
```

**Done when (you check):** compare the counts with the SonarQube UI. The planner's "safe" count must be no larger than the UI count for those rules.

---

## Prompt 4: Executor (Tirion runner + diff guard)

```
Task: the Executor (ARCHITECTURE.md §7). It edits code ONLY by calling Tirion. Read first:
docs/tirion-help/*.txt, test/fixtures/tirion-sample.jsonl and tirion-quota.*, and
.omega-ref/ recipe 52 (a coding agent as a worker).

1. src/worker/worktree.js
   - prepareWorktree({ repoDir, taskId, ticket, baseRef }) -> { dir, branch }:
     branch fix/task-<id>-t<ticket>, worktree in .worktrees/task-<id>-t<ticket>, from baseRef
     (origin/main, or the task's last pushed commit after a takeover). Always `git fetch` first.
   - removeWorktree(dir); pruneStaleWorktrees(repoDir) removes every .worktrees/* not owned by a
     live claim (called at worker startup, Prompt 6) and runs `git worktree prune`.
2. src/worker/prompt.js — renderFixPrompt({ file, issues, testCommand, previousError? }) from
   prompts/fix-issue.txt (create it from §7 exactly). previousError is cut to 15 lines and
   passed through redact(). Writes to a mode-600 temp file; returns its path.
3. src/worker/tirion.js — runTirion({ promptPath, cwd, timeoutSec, accessArgs, env }):
   - spawn `tirion --prompt @<path> --format jsonl --prompt-permission-mode fail-on-ask <accessArgs>`
     with detached: true; on timeout kill the whole group: process.kill(-pid, 'SIGTERM'), then
     SIGKILL after 30 s.
   - Parse stdout JSONL line by line (ignore bad lines, count them). Return
     { exitCode, timedOut, finalText, tokens: {input, output}, costUsd, kind } where kind is
     'ok' | 'skip' (final text starts with "SKIP:") | 'quota' | 'error'.
   - 'quota' detection comes from the REAL fixture (RESOURCE_EXHAUSTED, 429, rate limit text in
     stderr or JSONL error events) — write the matcher against the fixtures, not guesses.
   - Never treat exit code 0 as success by itself.
   - Tests use a fake `tirion` executable (test/fixtures/fake-tirion.js) put first on PATH, that
     replays a chosen fixture, can sleep (for the timeout test) and can spawn a child (to prove the
     group kill also kills the child).
4. src/worker/diffGuard.js — checkDiff({ dir, file, maxLines }) -> { ok } or { ok:false, reason }:
   exactly that one file changed (no new, deleted or renamed files), total changed lines <= maxLines,
   not empty (empty -> reason 'empty_diff').
5. src/worker/git.js — commit and push with the bot identity. Push authenticates through
   GH_TOKEN with a credential helper (`git -c credential.helper=...`), NEVER a token in the URL.
   Commit message: "fix(sonar): <rules> in <file> [task <id>, ticket <n>]".
6. src/worker/executor.js — execute({ task, issues, ticket, attempt, previousError, deps }):
   worktree -> prompt -> tirion -> diff guard -> commit -> fencedUpdate(step 'pushed', commit, branch)
   -> push. Returns one of: { result:'pushed', commit } | { result:'skipped', reason } |
   { result:'retryable', reason:'quota'|'network'|'timeout' } | { result:'failed', reason, error }.
   Every external call is a dep, so tests run without git, Tirion or a database.
7. tirion-settings.toml at the repo root: allow editing files and running tests in the worktree;
   deny git push, file deletion and web access. Use the syntax in docs/tirion-help/. Explain each
   rule in a comment.

Done when: unit tests pass, including the group-kill test, and a manual run
`npm run execute-one -- --task <id>` against the async fork pushes a real fix branch.
```

**Done when (you check):** open the pushed branch on GitHub. One file changed, the diff is small, and the commit is by the bot. Run `npm run lint:secrets`. After this prompt, set up the **Sunday insurance run**.

---

## Prompt 5: Verifier

```
Task: the Verifier (ARCHITECTURE.md §8, §10). It decides; Tirion's own "done" is never trusted.

1. deploy/target-ci/sonar.yml + deploy/target-ci/README.md: the workflow to copy into the target
   fork (.github/workflows/). On push to fix/** and on PRs: Node, install, run the tests, SonarQube
   scan with sonar.branch.name set from the branch. Document the fork's sonar-project.properties
   (reference branch for new code = main).
2. src/worker/verifier.js — verify({ task, issues, branch, commit, worktreeDir, deps }):
   a. Tests: run the task's test command in the worktree with an env STRIPPED of every secret
      (only PATH, HOME, NODE_*, LANG, TZ). Timeout 10 min. Capture the first 15 lines of failures.
   b. Wait for the analysis of exactly `commit`: poll projectAnalyses(branch) every 20 s until an
      analysis has revision === commit; if ceActivity shows that task FAILED -> retryable error.
      15-minute limit -> { result:'retryable', reason:'analysis_timeout' } (does not use an attempt).
   c. Gate: qualityGateStatus(branch) must be OK, else reason 'gate_failed' with the failing conditions.
   d. Issue gone: for each task_issues row, searchIssues(branch, component=file, rules=[rule]);
      fail with 'issue_still_present' if an open issue with that rule is within ±3 lines.
      Otherwise mark verified_fixed = true (fenced write).
   e. No new issues in the file versus main (compare rule+message counts) -> else 'gate_failed'.
   Returns { result:'pass' } | { result:'fail', reason, error } | { result:'retryable', reason }.
3. src/shared/github.js — through the `gh` CLI with GH_TOKEN in env:
   - findPrByLabel({ repo, label }) -> pr or null
   - createDraftPr({ repo, base:'main', head, title, body, label }): ALWAYS pass --repo <targetRepo>
     and --base main; refuse to run if targetRepo is not a fork owned by the bot/our account
     (check `gh repo view --json isFork,parent,owner`). Creates the label if missing.
   - markReady(pr). Rate limit: at most 1 PR per worker per minute.
4. src/worker/openPr.js — openOrReusePr(task): findPrByLabel first (no duplicates after a takeover);
   if two exist, keep the newest ticket's, close the other with a comment, recordEvent 'duplicate_pr'.
   Body from the §10 template (prompts/pr-body.md), with SonarQube issue links.
5. Repair hand-off: on 'fail' with attempt 1, the caller (Prompt 6) re-runs the Executor on the SAME
   branch with previousError = the failure text (gate conditions or test output, 15 lines).

Done when: unit tests (fake sonar, fake gh, fake test runner) cover pass, each fail reason, analysis
timeout, wrong-revision-first-then-right, duplicate PR; and `npm run verify-one -- --task <id>` on the
branch from Prompt 4 opens one draft PR on the FORK (never caolan/async) and marks it ready.
```

**Done when (you check):** the PR is on your fork, has the label, and shows "merge blocked" until the SonarQube check passes. Take a screenshot for the README.

---

## Prompt 6: Worker loop (Omega wiring, heartbeat, resume, takeover)

```
Task: the worker process that ties it together and survives being killed (ARCHITECTURE.md §5, §6).
Read .omega-ref/ recipe 39 (crash-safe workflow) and 52 first, and use Omega's
saved state the way they show — for resuming on the SAME machine only. The tasks row in PostgreSQL
stays the source of truth.

1. src/worker/heartbeat.js — startHeartbeat({ taskId, ticket }) every heartbeatMs using setInterval
   (unref'd); on a false result (fenced) it calls onFenced() once and stops. stop() is idempotent.
2. src/worker/runTask.js — the per-task state machine, resuming from task.step:
   - step null / 'fixing'  -> Executor (from task.commit if set, else origin/main)
   - 'pushed' / 'verifying' -> if the branch is not ours (takeover), push task.commit to our new
     branch fix/task-<id>-t<ticket>; then Verifier
   - 'pr_open' -> openOrReusePr (finds the existing PR by label), then done
   Rules:
   - Every write is a fencedUpdate; false -> recordEvent 'fenced', abandon, return.
   - attempts increments ONLY when a fix is judged and fails (Verifier 'fail' or diff guard).
     A takeover, crash, quota pause or retryable error never uses an attempt.
   - attempt 1 fail -> repair on the same branch; attempt 2 fail -> needs_human with reason.
   - 'skipped' -> status skipped with reason. Pass -> status done.
   - retryable -> back off 30 s, 60 s, ... max 15 min (recordEvent 'pause' with reason), then retry
     the same step. Quota pauses are reported, not hidden.
3. src/worker/main.js — the worker as an Omega agent process (defineAgentProcess, clear duty text,
   scopes) on the existing harness:
   - startup: pruneStaleWorktrees, upsert workers row (tirion_ok / vortex_ok from `tirion vortex status`),
     recordEvent 'worker_start'.
   - loop: claimTask -> if claims > maxClaims: needs_human 'crash_loop' -> else heartbeat + runTask
     -> repeat. No task: sleep 30 s. Job stopped/finished or budget reached: finish the current step
     and exit 0.
   - SIGTERM: stop claiming, finish the current step if under 60 s, else exit (the lease expires and
     someone else takes over). Log 'worker_stop'.
   - a heartbeat log line every 5 minutes even when idle (proof for the 6-hour log).
4. scripts/pull-the-plug.sh — starts a worker, waits until a task reaches step 'pushed', kill -9's the
   worker's process group, starts it again, then prints the events for that task. Expected: resume
   from 'pushed' with no second Tirion run and no duplicate PR.
5. Tests:
   - runTask resumes correctly from each step (fake deps).
   - fenced mid-task -> abandons without further writes.
   - takeover: worker A claims, its lease expires (set alive_until in the past), worker B claims,
     A's next write is fenced, B finishes; exactly one PR.
   - crash_loop after 3 claims.
   - "no repeated work": count Tirion calls and PR creations across a simulated kill + restart.

Done when: all tests pass; scripts/pull-the-plug.sh against the async fork shows the resume with
one Tirion run and one PR; two workers running together never touch the same task.
```

**Done when (you check):** run `scripts/pull-the-plug.sh` twice. Then run two workers locally and `docker stop` neither, just `kill -9` one. The other must take over within about a minute. This is your demo backbone.

---

## Prompt 7 (written Monday)

Pre-scan, Reporter (the morning report, including "Duplicate work after restarts: 0" and deferred-issue counts), npm-script CLI (`submit`, `start`, `status`, `report`), `deploy/systemd/` units (with `Restart=always` and `KillMode=control-group`, so a killed worker's Tirion children are cleaned up too), and the chaos timer. Claude Code writes this prompt on Monday from what Prompts 1–6 actually produced.
