# SHARIK-LAYLA

Every night, SHARIK-LAYLA fixes safe SonarQube issues in a repository with Tirion (the Sonar Tirion CLI), run by agents built on Future AGI's Omega. It opens a pull request only when the tests pass, the SonarQube quality gate passes, and SonarQube confirms the issue is gone from the fix branch. A human approves every merge in the morning.

Built for the Night Shift hackathon (WeMakeDevs × Sonar × Future AGI), team codeforge. The chore it takes on is idea #1 from the brief, tech debt: code smells nobody wants to fix by hand. The target is a fork of `caolan/async` (MIT).

> **Status:** the pieces below exist and are tested. The 6-hour unattended run has **not** happened yet; see [Results](#results).

## How a night runs

1. **Submit.** `npm run submit -- <owner/repo>` runs the Pre-scan: access, tokens, quota, tests on the target `main`, workers online, branch protection. It prints a checklist and stores the answers as a job.
2. **Start.** `npm run start -- <job>` marks the job running. From here on nobody touches anything.
3. **Control and workers.** The control process (`npm run control`) runs the Planner at the start and every hour: it reads open SonarQube issues, keeps the safe ones (rule allowlist in `config/rules.json`, maintainability impact only, file has tests) and writes one task per file, at most 5 issues each. Workers (`npm run worker`, one per machine) claim a task, fix it with Tirion, and verify it:
   - **Executor:** fresh worktree and branch, fix prompt, `tirion --prompt`, diff guard (exactly the task's file, at most 30 changed lines), commit, push.
   - **Verifier:** runs the tests with a secret-free environment, waits for SonarQube's analysis of the exact pushed commit, checks the quality gate, that every issue is gone (same rule within ±3 lines) and that the file has no new issues, then opens a draft PR labelled `sharik-task-<id>` and marks it ready.
   - A failed fix gets one repair try; a second failure marks the task `needs_human` with a reason.
4. **Stop.** The window is 11 PM to 7 AM IST. The control process stops the job at the window end or when the budget is spent.
5. **Report.** When a job has stopped, for any reason, the control process writes `runs/<date>-job<id>/report.md`, `timeline.md` and `events.jsonl` from the database, once per job. `npm run report -- <job>` writes them again by hand.

Operate a job with `npm run status -- <job>` and `npm run stop -- <job>`.

## Architecture

```
 You (laptop)        npm run submit / start / status / stop / report
                                  │
 ┌──────────────────────── VM 1 ──┴──────────────────────────────┐
 │  CONTROL (Omega agent processes, no AI model)                 │
 │    Pre-scan ─▶ Planner (start + hourly) ─▶ Reporter (morning) │
 │                                                               │
 │  PostgreSQL: jobs, tasks (claims, tickets, leases), events,   │
 │              Omega workflow checkpoints, tool journal         │
 │                                                               │
 │  WORKER B                                                     │
 └───────────────────────────────────────────────────────────────┘
 ┌──────────────────────── VM 2 ─────────────────────────────────┐
 │  WORKER A   (the demo switches this machine off)              │
 └───────────────────────────────────────────────────────────────┘
   each worker, per task, as one Omega workflow (run id task-<id>):

     route ─▶ fix ─────────▶ verify ─────────────────▶ open_pr ─▶ done
               Tirion          tests + SonarQube gate    draft PR,
               edits 1 file    issue gone, no new ones   label sharik-task-<id>
               ▲                 │
               └── repair (1x) ──┘
                                  │
        GitHub fork of caolan/async (one branch + PR per task)
        SonarQube Cloud (analysis of the exact pushed commit)
```

Control and workers share one PostgreSQL database and nothing else. The `tasks` row is the source of truth; a worker's disk never is. Only the fix step uses an AI model (through Tirion); the Reporter can add one optional summary call. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, the schema and the failure table.

### Where Omega is used

| Omega piece (1.4.2) | What it does here | Code |
|---|---|---|
| `defineHarness` + `defineAgentProcess` | Pre-scan, Planner, control scheduler, Reporter and each worker run as governed agent processes with a stated duty and scopes | `src/agents/`, `src/worker/main.js` |
| `defineWorkflow` + `AgentWorkflowRunner` | The per-task pipeline route → fix → verify → open_pr, with a repair loop edge | `src/worker/taskWorkflow.js` |
| `PostgresWorkflowRunStore` | Saves a checkpoint after every step, so a worker on another machine resumes the same run | `src/worker/checkpoints.js` |
| Durable tool journal | A step that finished is replayed from the journal, not run again | `src/worker/toolJournal.js` |

```
src/agents/    Omega agent definitions (scheduler, planner, pre-scan, reporter)
src/control/   Pre-scan, Planner, scheduler, job commands, Reporter
src/worker/    Executor, Verifier, PR opening, the per-task Omega workflow, the claim loop
src/shared/    config, database, GitHub and SonarQube clients, logging, redaction
db/migrations/ PostgreSQL schema      deploy/    systemd units and target-fork CI
scripts/       pull-the-plug, doctor, chaos kill, claims stress test
```

## Crash safety

- **Claims.** A worker claims a task with one atomic `UPDATE ... FOR UPDATE SKIP LOCKED` statement, so two workers never take the same task.
- **Tickets and fencing.** Every claim gets a ticket from a database sequence. Every task write includes `AND ticket = <mine>`; a stale worker's write updates 0 rows, so it logs `fenced`, drops the task and claims another. Branch names contain the ticket, so a stale worker can only push to its own old branch, and PRs are deduplicated by label.
- **Heartbeat and lease.** A running worker extends its task's lease every 10 s to 45 s, measured with the database's clock. A worker machine that dies loses its tasks after 45 s, and the other worker takes over from the last pushed commit. A task claimed more than 3 times is parked as `needs_human` (`crash_loop`).
- **Omega workflow checkpoints.** Each task runs as an Omega workflow (fix, verify, open PR, with a repair edge) whose checkpoints are saved in PostgreSQL (`omega_workflow_runs`, run id `task-<id>`), so any worker on any machine resumes the same run. If a checkpoint and the `tasks` row disagree, the row wins.
- **Quota and network errors never use an attempt.** The worker backs off 30 s, 60 s, ... up to 15 minutes. With `TIRION_MODELS` set it first retries the same step at once with the next model in the list, and only backs off when every model returned quota.
- **Pull the plug.** `scripts/pull-the-plug.sh` starts a real worker, waits until a task reaches `pushed`, sends `kill -9` to the worker's whole process group, starts it again and prints the events. The expected result is a takeover from `pushed`, one Tirion run and one PR. `--fake` runs it on one machine against a fake `tirion`, `gh` and SonarQube. For a night, `deploy/systemd/` has an optional chaos timer that does the same to the worker at a random time.

## Quick start (local)

You need Node.js 22.18 or newer, Docker, and for a real run the `tirion` and `gh` CLIs.

```bash
npm ci
docker compose up -d postgres        # PostgreSQL on 127.0.0.1:5432
cp .env.example .env                 # then fill in the settings; never commit .env
npm run migrate                      # applies db/migrations/*.sql
npm run doctor                       # checks node, tirion, gh, the database and the setting names
npm test                             # node:test; the database tests need DATABASE_URL
npm run coverage                     # lcov report in coverage/lcov.info
scripts/pull-the-plug.sh --fake      # kill -9 a worker mid-task, watch it resume
```

All configuration is read in `src/shared/config.js`. Optional: `TIRION_MODELS` is a comma-separated list of `<provider_profile>:<model>`, for example `claude_code:claude-sonnet-5-5,gemini:gemini-flash-lite-latest`. The Executor passes the entry in use to Tirion as `--build-provider-profile` and `--build-base-model`, and every `tirion_run` event records the model used. The first entry also writes the Reporter's optional summary; without `TIRION_MODELS` the report is complete without it.

## Running on two Linux VMs

Workers run on Linux only, because Omega cannot run commands on plain Windows. One VM runs PostgreSQL, the control process and a worker; the other runs a worker. The systemd units (restart on crash, kill Tirion with the worker, logs in `runs/`), the install steps for Ubuntu and the optional chaos timer are in [deploy/systemd/README.md](deploy/systemd/README.md).

## SonarQube for the target fork

The Verifier waits for a SonarQube Cloud analysis of the exact pushed commit, so the fork needs a CI workflow, a token and the right project settings. See [deploy/target-ci/README.md](deploy/target-ci/README.md).

## Known limits

- The control server and database are a single point of failure. Workers pause; nothing is lost.
- Execution is at-least-once. Fenced writes and PR lookup by label prevent duplicate outcomes. The morning report counts any duplicate work that still happened ("Duplicate work after restarts").
- "Verified fixed" means SonarQube no longer reports the issue on the fix branch. The count on `main` only drops after humans merge.
- Omega can't run commands on plain Windows, so the workers run on Linux.
- This repository uses git's SHA-256 object format. GitHub's `actions/checkout` and the SonarQube scanner's git library cannot read it, so CI clones with plain `git` and the scan runs without git (SCM) data. The target fork is a normal SHA-1 repository and is not affected.

## Results

*Not run yet.* After the real overnight run this section will be filled from the files in `runs/` (the log of the 6+ hour run, `report.md`, `timeline.md`) and nothing else: the numbers, the pull requests and any problems found. Until then, no result is claimed here.

## How it was built

All application code in this repository was written by **Tirion** (the Sonar Tirion CLI) in headless sessions, which are listed in [docs/build-log.md](docs/build-log.md). **Claude Code** (Anthropic) was used to write the architecture and the Tirion prompts, to drive the Tirion sessions, and to review and test their output. It did not write application code. The prompts are in [docs/prompts/](docs/prompts/).

Models used inside Tirion: Gemini Flash Lite (Prompt 1) and Claude Sonnet 5.5 through Tirion's `claude_code` provider (Prompts 2–8). Prompt 8 was a cross-check of the whole build; its fixes are listed in the build log.

Stack: JavaScript (ESM, JSDoc with `// @ts-check`) on Node.js 22.18+, Omega 1.4.2 (`@future-agi/omega-core`, `-sdk` and `-memory`), PostgreSQL via `pg`, GitHub via `gh`, SonarQube Cloud, `node:test`.

## License

MIT. See [LICENSE](LICENSE).
