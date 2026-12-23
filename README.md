# Vigilante

**An overnight agent crew that fixes safe SonarQube issues in your repository while you sleep, survives crashes and dead machines, and leaves you verified pull requests and a morning report.**

> Execution can be interrupted. Progress must remain recoverable.

Built for the **WeMakeDevs × Sonar × Future AGI Night Shift Hackathon 2026** by team **codeforge**. Internal codename: SHARIK-LAYLA.

Vigilante plans work from SonarQube Cloud, hands each fix to **Tirion** (Sonar's coding CLI) inside a **Future AGI Omega** workflow, checks every fix independently (tests, a SonarQube analysis of the exact pushed commit, the quality gate, "issue gone", "no new issues"), and only then opens a pull request. Nothing is ever merged for you.

---

## Contents

- [What it does](#what-it-does)
- [Quick start (one machine)](#quick-start-one-machine)
- [Running on two machines](#running-on-two-machines)
- [How a night works](#how-a-night-works)
- [Architecture](#architecture)
- [Crash recovery and failover](#crash-recovery-and-failover)
- [The dashboard](#the-dashboard)
- [Tonight's run (evidence)](#tonights-run-evidence)
- [Safety and quality rules](#safety-and-quality-rules)
- [AI tools used](#ai-tools-used)
- [Testing](#testing)
- [Repository layout](#repository-layout)
- [Known limits](#known-limits)
- [License](#license)

---

## What it does

- **Plans** safe issues from SonarQube Cloud. A rule must be on the allowlist, the impact must be maintainability LOW or MEDIUM, the file must have tests, and nothing excluded at pre-scan is touched. One task per file.
- **Fixes** each task with Tirion in a fresh git worktree, behind a diff guard that allows only the task's file and at most 30 changed lines.
- **Verifies** every fix independently: it never trusts Tirion's own "done".
- **Opens a pull request** only after every check passes, labelled per task, for a human to review.
- **Survives failure.** Leases, fencing tickets and Omega checkpoints in PostgreSQL let another worker take a task over from its last finished step, with nothing lost and nothing done twice.
- **One worker at a time, with a standby.** worker-a does the work. worker-b watches and takes over only if worker-a goes silent for 60 seconds.
- **Reports.** A live dashboard and workflow map while it runs, and a morning report at the end that shows each issue, its code change and the time it took.
- **Spends carefully.** It works within a budget and a time window, and backs off on quota, rate-limit, network and auth errors without using up attempts.

---

## Quick start (one machine)

You need **Docker** (Docker Desktop on Windows or macOS). No `.env` file and no cloud account.

```bash
git clone https://github.com/S-BIT06/VIGILANTE.git
cd VIGILANTE
docker compose --profile night up -d --build
```

Open **http://localhost:3001**. There's no sign-in, and the app listens on `127.0.0.1` only. Then, in the dashboard:

1. **Setup:** paste your keys and pick the repository.

   | What | Details |
   |---|---|
   | GitHub fine-grained token | Only your fork. Repository permissions **Contents**, **Pull requests** and **Issues**: all read and write (Issues is needed for the PR label) |
   | SonarQube Cloud | Token, organization key, project key |
   | Model for Tirion | Provider, model and API key (Gemini 3.5 Flash Lite is the cheapest) |

   Once, in SonarQube Cloud, turn **Automatic Analysis off**. In your fork, add `.github/workflows/sonar.yml` (copy `deploy/target-ci/sonar.yml`) and a `SONAR_TOKEN` Actions secret.
2. **Pre-scan:** checks the fork, push access, Actions, the SonarQube workflow, a planner dry run, and that the workers are ready.
3. **Start shift:** choose the window and the budget, then close the tab if you like. The night runs on the server, not in the page. When you open the dashboard again it reconnects to the live feed by itself.

Your keys are stored encrypted (AES-256-GCM) under a key generated on first start and kept in a Docker volume. They never appear in a log, a URL or a command line.

```bash
docker compose --profile night down      # stop; your data stays
docker compose --profile night down -v   # stop and delete everything, including saved keys
```

More detail: [`docs/QUICKSTART.md`](docs/QUICKSTART.md).

**What one machine protects against:** if a worker process crashes, the other one takes over. If the whole machine loses power, the night pauses. When the machine and Docker are back, every container restarts by itself and the night continues from its saved steps.

---

## Running on two machines

For protection against a **whole machine dying**, put the database, control and worker-b on one machine and worker-a on a second machine that connects to the first one's PostgreSQL. If the second machine dies, worker-b takes over within about a minute and the night keeps going.

Tonight's run used this layout on AWS (two EC2 instances in one region). The dashboard was reached through an SSH tunnel, so nothing was exposed to the internet. Any two Linux machines work the same way: [`docs/TWO-MACHINES.md`](docs/TWO-MACHINES.md) has the steps, with an AWS example. For a shared server, put HTTPS in front of port 3001 and set `AUTH_MODE=accounts`, so people have to sign in.

---

## How a night works

1. **Pre-scan** asks every question before the night starts, so nobody needs to touch anything afterwards.
2. **Planner** (control): fetches open issues, keeps the safe ones, groups them by file and writes `queued` tasks. It runs at the start and **again every hour**, picking up new issues in files it hasn't planned yet.
3. **Claim:** the active worker claims a task atomically (`FOR UPDATE SKIP LOCKED`) and gets a monotonic **ticket** (fencing token) and a 45-second lease, renewed every 10 seconds.
4. **Executor:** creates worktree `fix/task-<id>-t<ticket>`, renders the prompt, runs `tirion --prompt … --format jsonl`, applies the diff guard, then commits and pushes. Tirion itself is not allowed to push.
5. **CI on the fork** runs the tests and the SonarQube branch analysis.
6. **Verifier:**
   - runs the tests
   - waits for SonarQube's analysis of **that exact commit**
   - checks the quality gate
   - checks each issue is gone and the file has no new issues
   - on a failure, gives Tirion one repair try; after a second failure, marks the task `needs_human` with a reason
7. **Open PR:** a draft PR labelled `sharik-task-<id>`, marked ready once open.
8. **Reporter:** writes the morning report from the database when the window ends.

---

## Architecture

```mermaid
flowchart LR
    You["You (dashboard)"] --> Web["Web app<br/>Fastify + React"]
    Web --> PG[("PostgreSQL<br/>tasks, leases, tickets,<br/>checkpoints, events")]
    Control["Control<br/>pre-scan, planner,<br/>scheduler, reporter"] --> PG
    WA["Worker A (active)<br/>Omega + Tirion"] --> PG
    WB["Worker B (standby)<br/>Omega + Tirion"] --> PG
    WA --> GH["GitHub fork<br/>branches + PRs"]
    WB --> GH
    GH --> SQ["SonarQube Cloud<br/>analysis + gate"]
    SQ --> WA
    SQ --> WB
    Control --> Report["Morning report"]
```

| Part | Job |
|---|---|
| **PostgreSQL** | The only shared state: tasks, issues, leases, tickets, Omega checkpoints (`omega_workflow_runs`), events, encrypted settings |
| **Control** | Pre-scan, hourly planner, window and budget enforcement, outage detection, morning report |
| **Workers** | Executor + Verifier as an Omega workflow (`fix → verify → open_pr`, with a repair edge), one task at a time |
| **Web app** | Fastify 5 + TypeScript server, React 19 + Vite + Tailwind client. Mirrors the backend's state and streams it live over SSE |
| **Supervisor** | `scripts/supervise.js` decrypts the settings for control and the workers, and restarts them when you change a key |

The Omega agents are Pre-scan, Planner, Scheduler and Reporter (`src/agents/`), plus the per-task workflow (`src/worker/taskWorkflow.js`). Full design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Crash recovery and failover

| What fails | What happens |
|---|---|
| A worker process crashes | Docker restarts it. It resumes from the task's saved step |
| The active worker's machine dies | Its lease expires after 45 s. worker-b sees worker-a silent for 60 s, records a `failover` event, claims the task with a **higher ticket**, and continues from the last finished step |
| The old worker wakes up | Its writes carry the old ticket, so they update 0 rows. It logs `fenced` and drops the task |
| Died while fixing | The fix is redone from the last pushed commit (at-least-once execution) |
| Died after the push, or while verifying | The same commit is pushed to the new branch and verified, without running Tirion again |
| Died while opening the PR | The PR is looked up by its label, so it's never opened twice |
| A task keeps crashing workers | After repeated claims it's marked `needs_human` (`crash_loop`) |
| Quota, rate limit, network or auth error | Backs off 30 s, 60 s … up to 15 min, without using up an attempt |
| Budget reached | The job stops. Workers finish their current step |

If an Omega checkpoint and the `tasks` row disagree, the row wins and a `checkpoint_mismatch` event is logged.

---

## The dashboard

- **Dashboard:** progress, live events, costs, workers.
- **Workflow:** a read-only map of the system (you, the web app, PostgreSQL, control, worker A, worker B, the GitHub fork, the SonarQube gate, the morning briefing). Every node shows its live status, and animated packets show work flowing. Worker B shows "Standby" until it takes over.
- **Live night, Pull requests, Reports, Task detail:** the night as it happens and afterwards.
- **Setup, Pre-scan, Start shift, Settings:** keys, checks and starting a night.

The live feed reconnects by itself after a dropped connection, a sleeping laptop or a closed tab, and fills in everything that happened meanwhile.

---

## Tonight's run (evidence)

**Job #2 on `karthikm-ux/async`** (a fork of `caolan/async`, MIT). Window **Dec 23, 2026, 16:57 → 22:57 IST** (6 hours), budget $10, one active worker plus a standby, on two AWS EC2 instances.

**Final result:** the job ended by itself at 22:57 with **37 of 37 tasks done, 50 issues fixed and verified, 37 pull requests and none merged**, for $0.61. Median time per file: 2 min 8 s.

- [Morning report](docs/evidence/night-2026-12-23/report.md): for each fix, what the issue was, the code change, how it was checked and how long it took. We added these details to the report after the window closed and wrote it again from the same database.
- [Timeline](docs/evidence/night-2026-12-23/timeline.md) and [full event log](docs/evidence/night-2026-12-23/events.jsonl).
- **What went wrong:** while the GitHub token lacked permissions, tasks 1 and 2 ran Tirion six times each instead of once. No task opened two pull requests.

**This was not six unattended hours.** The job ran for its whole window, but people stepped in during it. Every intervention is listed below, so the unattended time can be worked out from it. The longest time with no intervention was 1 h 55 min (19:03 → 20:58), and the last one ran from 21:35 to the end. The report's "longest stretch without an outage" does not subtract interventions.

**Interventions by people during the window (IST)**

| Time | What we did |
|---|---|
| 17:15–18:02 | Changed the permissions of the GitHub token three times |
| 17:40 and 17:52 | Redeployed control and the workers: standby mode, then the SonarQube branch fix |
| 17:57–18:06 | Put tasks that had stopped on the token errors back to work, with SQL updates of their rows in `tasks` (status, lease, and the claim count of tasks 1 and 2). Their fixes were already verified |
| 18:41–18:44 | First pull-the-plug test: stopped the worker machine, then started it again |
| 19:03 | Pushed the seeded issues to the fork (below) |
| 20:58 | Pushed a change to four more files of the fork, for the recorded pull-the-plug test |
| 21:31–21:35 | Recorded pull-the-plug test: stopped the worker machine, then started it again |

**Timeline**

| Time (IST) | Event |
|---|---|
| 16:57 | Night started from the dashboard. 27 tasks planned from 37 safe S3504 issues |
| 16:57–18:00 | Setup problems found and fixed live: GitHub token permissions (Contents, then Issues, then Pull requests), and a bug where SonarQube Cloud doesn't list analyses for short-lived branches (fixed in `83e21af`) |
| 17:40 | Standby mode deployed: worker-b stands by, worker-a works |
| 18:02 | First verified pull request opened |
| 18:41:31 | **Pull-the-plug test:** the worker-a machine was force-stopped mid-task (task 22, fixing step) |
| 18:42:31 | worker-b recorded `failover` (worker-a silent 67 s), took task 22 over and carried on from its saved step, then pushed and verified it |
| 18:43:53 | worker-a's machine started again. worker-a rejoined by itself and opened PR #23. worker-b went back to standby |
| ~19:00 | All 27 planned tasks done: 27 verified PRs. Cost about $0.43 |
| 19:30 | The hourly plan picked up 6 files with seeded issues (see below) |
| 21:30 | The hourly plan picked up 4 more files, with original `var` lines from 2015 to 2019 |
| 21:31:36 | **Second pull-the-plug test, recorded:** the worker-a machine was force-stopped while it was checking the fix of task 34. worker-b took over after 67 s, checked the **same commit** without another Tirion run, and opened [one pull request](https://github.com/karthikm-ux/async/pull/34). worker-a was back at work 18 s after its machine was started again. [Video and log](docs/evidence/pull-the-plug-2026-12-23.md) |
| 22:57 | The window ended. The job stopped by itself and wrote the morning report |

**Seeded issues, disclosed.** The first plan ran out of safe work after about two hours. To give the rest of the window real work, we turned 32 `const`/`let` declarations in the fork's `lib/` back into `var` (commit `ec3c0e2`, *"seed var declarations for the Vigilante demo night"*). Lint stayed clean and all 703 tests passed. SonarQube flagged 11 of them. The hourly planner took the 9 in files it had not handled yet; the other 2, in `retryable.js` and `applyEach.js`, stay open. So of the 46 issues fixed in the first 33 pull requests, 37 were there before and 9 were seeded. The event log itself was never edited.

**The four files at 21:30** (`seq.js`, `timeout.js`, `whilst.js`, `doWhilst.js`) hold original code, not seeded issues. SonarQube did not report their `var` lines until we modernised the other lines around them by hand (commit `eeea3ad`). With them, the night's total is 37 pull requests fixing 50 issues, for $0.61.

Every timestamp, commit SHA and PR number above can be checked on GitHub and SonarQube Cloud.

---

## Safety and quality rules

- **Rules:** `config/rules.json` allows S3504 (`var` → `let`/`const`), denies the risky ones (S3776, S107, S138, S1192, S1172) and sends some cases to a human.
- **Diff guard:** exactly one file, at most 30 changed lines, not empty.
- **Tirion's sandbox** (`config/tirion-worker-settings.toml`): may edit and run tests; may not push, delete files or use the web.
- **Human merge only:** PRs are opened for review, never merged.
- **Secrets:** never committed, never logged (redaction plus a secret scan), stored encrypted. The repo has `npm run lint:secrets`.
- **SonarQube gate on every fix branch:** a fix that fails the gate never becomes a PR.

---

## AI tools used

| Tool | Used for |
|---|---|
| **Tirion** (Sonar) | The main build tool: the backend, in the sessions listed in [`docs/build-log.md`](docs/build-log.md), with Claude Sonnet 5.5 as its model. It also writes the fixes during a night |
| **Claude Code** (Anthropic) | Planning, prompts and review; work on the web app and its connection to the backend; the AWS setup; the fixes and the standby mode added on Dec 23; documentation |
| **Gemini 3.5 Flash Lite** (Google) | The model behind Tirion during the night |

---

## Testing

```bash
npm install
npm test            # backend: node:test, 688 tests (needs PostgreSQL for the DB tests)
npm run coverage    # writes coverage/lcov.info
```

The suite covers claims under concurrency, fencing, leases, checkpoints, the planner, the verifier (including short-lived SonarQube branches), takeovers, standby and failover, outages, backoff, the diff guard, redaction and the reporter. A `kill -9` drill (`scripts/pull-the-plug.sh`, `scripts/docker-pull-the-plug.sh`) checks that a killed worker resumes with exactly one Tirion run and one PR.

---

## Repository layout

```text
src/
  agents/      Omega agents: pre-scan, planner, scheduler, reporter
  control/     planner, scheduler (hourly plans, window, budget), pre-scan, reporter, CLIs
  worker/      claim loop with standby, executor (Tirion), verifier, PR opening, checkpoints
  shared/      config, PostgreSQL access, GitHub and SonarQube clients, redaction, settings
web/
  server/      Fastify API, backend bridge, SSE live feed, encrypted settings
  client/      React dashboard, workflow map, setup, pre-scan, live night, reports
db/migrations/ ordered SQL migrations
config/        rules.json, Tirion worker settings
prompts/       Tirion fix prompts
scripts/       supervisor, Docker entrypoint, pull-the-plug drills, doctor, stress tests
deploy/        fork CI workflow (target-ci), systemd units
docs/          ARCHITECTURE.md, QUICKSTART.md, build log
test/          node:test suite and fixtures
docker-compose.yml, Dockerfile
```

---

## Known limits

- The control machine and its database are a single point of failure. If they go down, workers pause; nothing is lost.
- Execution is at-least-once: a step interrupted mid-way (for example a Tirion run) is redone. Fenced writes and PR lookup by label prevent duplicate outcomes.
- "Verified fixed" means SonarQube no longer reports the issue on the fix branch. The count on `main` only drops once a human merges the PR.
- Omega can't run commands on plain Windows, so the workers run in Linux containers. Docker Desktop handles that.
- Vigilante only sees what SonarQube reports. In our fork SonarQube reported 47 of the 170 `var` lines in `lib/`: nearly every file with one or two, and almost none with three or more. A clean result does not mean every `var` is gone.
- Only one rule is enabled (S3504). Other issues are left for a person, and a file gets one task per night, so an issue that appears in it later waits for the next night.
- On one machine, a power cut pauses the night instead of failing over. Use two machines for that.

---

## License

MIT, see [LICENSE](LICENSE).
