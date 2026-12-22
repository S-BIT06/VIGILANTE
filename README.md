# Vigilante

**A crash-resilient, distributed autonomous developer-workflow platform powered by Future AGI's Omega and Sonar's Tirion.**

> **Execution can be interrupted. Progress must remain recoverable.**

Vigilante is an open-source engineering project built for the **WeMakeDevs NightShift Hackathon 2026**. It is designed to run routine software engineering workflows overnight across independent worker nodes using Future AGI's Omega framework, recover safely from crashes without losing progress or blindly repeating side effects, verify changes with Tirion and SonarQube Cloud, and deliver auditable morning reports alongside pull-request-ready branches awaiting human approval.

> **Status:** Phase 0 (architecture and planning) is complete. Phase 1 provides a runnable Omega agent scaffold (`night-shift-greeter`), harness integration, a Windows-compatible workspace-only sandbox provider, `node:test` unit tests, and initial SonarQube configuration. The Coordinator API, PostgreSQL persistence, durable checkpoints, leases, fencing tokens, worker handoff, and automated recovery engine are **planned** and **not yet implemented**.

---

## Contents

- [Overview](#overview)
- [Core Capabilities](#core-capabilities)
- [System Architecture](#system-architecture)
- [Crash Recovery & Worker Handoff](#crash-recovery--worker-handoff)
- [Resilience Engine](#resilience-engine)
- [How a night runs](#how-a-night-runs)
- [If the machine goes away](#if-the-machine-goes-away)
- [Technology Stack](#technology-stack)
- [Repository Structure](#repository-structure)
- [Development Roadmap](#development-roadmap)
- [Testing & Reliability](#testing--reliability)
- [Getting Started](#getting-started)
- [Project Status](#project-status)
- [Security & Quality Principles](#security--quality-principles)
- [Contributing & License](#contributing--license)

---

## Overview

### What Vigilante Is

Vigilante is a distributed overnight coding-agent platform structured around three clean layers:

1. **Coordinator API (control plane)** — a modular monolith managing workflow orchestration, scheduling, worker health, leases, fencing, and recovery sweeps.
2. **PostgreSQL (authoritative state store)** — the single source of truth for workflow progress, task ownership, checkpoints, external operation records, artifacts, and execution events.
3. **Independent worker processes** — decoupled Node.js nodes executing multi-step engineering workflows via **Future AGI's Omega** runtime and reporting progress back through API-mediated calls.

### The Problem

Long-running autonomous engineering workflows (triage, targeted fixes, test repair, maintenance sweeps, and morning digests) fail in predictable ways:

- Worker processes crash, hang, or lose power mid-step.
- Network partitions isolate a primary worker while a secondary node assumes ownership.
- Naive retries redo completed work or duplicate irreversible external side effects.
- In-memory state vanishes on restart, leaving no reliable audit trail.
- Unchecked autonomous edits risk regressions, secret leaks, or bypassed quality gates.

### Design Principles

| Principle | Meaning |
| --- | --- |
| **Recoverable by design** | Execution may stop at any boundary; durable checkpoints allow resumption from the last valid committed state. |
| **No split-brain writes** | Exclusive ownership is enforced via time-bounded leases and monotonically increasing fencing tokens checked atomically in PostgreSQL. |
| **Honest delivery semantics** | Targets **at-least-once execution with effectively-once outcomes** via idempotency keys and reconciliation—never claiming impossible exactly-once delivery across arbitrary external APIs. |
| **Human-in-the-loop delivery** | Autonomous agents prepare verified branches and reports; they never bypass quality gates or silently merge into `main`. |
| **Evidence over claims** | Execution records rely on genuine database timestamps so recovery drills, quality results, and overnight runs remain auditable. |

---

## Core Capabilities

Target capabilities planned across Phases 2–6:

- **Multi-agent developer workflows** — separated Planner, Executor, Verifier, and Reporter roles built on Omega with explicit least-privilege tool boundaries.
- **Durable checkpoints** — versioned, SHA-256 checksummed snapshots written transactionally between workflow steps.
- **Independent worker processes** — deployable nodes (Worker A, Worker B, ... N) decoupled from the control plane and holding no authoritative local state.
- **Heartbeat & health tracking** — worker liveness evaluated against PostgreSQL server time, distinguishing brief delays (`suspect`) from confirmed failure (`offline`).
- **Atomic task claiming & leases** — exclusive time-bounded ownership via `FOR UPDATE SKIP LOCKED` and a partial unique active-lease constraint.
- **Fencing tokens** — globally monotonic tokens issued on every claim and reassignment; stale writes from outdated workers are rejected before corrupting progress.
- **Idempotency & reconciliation** — deterministic operation keys recorded before external side effects to replay completed results and surface uncertain in-flight operations.
- **Automated recovery & handoff** — stateless recovery loop expiring abandoned leases, validating checkpoints, escalating unsafe operations, and returning recoverable tasks to the pool.
- **Auditable Event Ledger** — append-only timestamped log of transitions, lease events, checkpoints, fencing rejections, and recovery outcomes (with planned hash chaining).
- **Quality-gated delivery** — planned integration with **Tirion**, **SonarQube Cloud**, automated tests, and draft pull requests requiring human approval before merge.

---

## System Architecture

Vigilante starts as a **modular monolith** control plane paired with **independently deployable workers**. Distributed infrastructure that is unnecessary for v1 (Kubernetes, Kafka, Redis, microservice sprawl) is intentionally omitted.

### Component Responsibilities

| Component | Responsibility | State Authority |
| --- | --- | --- |
| **Coordinator API** | Fastify HTTP control plane *(planned)* handling workflow submission, scheduling, worker registration, heartbeats, task claiming, lease renewal, checkpoint commits, operation tracking, and report queries. Hosts the stateless Recovery Coordinator loop. | Delegates to PostgreSQL |
| **PostgreSQL** | Stores workflows, schedules, tasks, workers, leases, fencing sequence, checkpoints, operations, artifacts, and append-only events. Uses `clock_timestamp()` as the single authoritative clock. | **Authoritative** |
| **Worker Processes** | Independent Node.js processes (Worker A, Worker B, ... N) executing Omega workflows, renewing leases, calling least-privilege tools, and writing progress exclusively via the Coordinator API. | Non-authoritative |
| **Omega Agent Layer** | Runs separated roles via `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` with strict tool allowlists. | Checkpointed to PostgreSQL |
| **Resilience Engine** | Seven isolated modules: Checkpoint, Heartbeat, Lease, Fencing Token, Recovery Coordinator, Idempotency, and Event Ledger. | Backed by PostgreSQL |
| **Quality & Delivery** | Runs automated tests, **Tirion** remediation, **SonarQube Cloud** scans, and draft PR preparation. | Artifacts in PostgreSQL; PRs gated on GitHub |

### Target Architecture Diagram

> Illustrates the planned target architecture (Phases 2–6), not the current Phase 1 scaffold.

```mermaid
flowchart TD
    User["Developer / Scheduler"]
    UI["Optional Dashboard (Phase 5)"]

    subgraph ControlPlane["Coordinator Control Plane"]
        API["Coordinator API"]
        Res["Resilience Engine (7 Modules)"]
    end

    PG[("PostgreSQL (Authoritative Store)")]

    subgraph Workers["Independent Worker Processes"]
        WA["Worker A (Primary) — Omega Agents"]
        WB["Worker B (Secondary) — Omega Agents"]
    end

    subgraph Delivery["Quality & Delivery Pipeline"]
        Repo["Target Git Repository"]
        Gate["Tirion & SonarQube Cloud"]
        PR["Draft PR (Human Approval)"]
    end

    User -->|"Submit Workflow"| API
    UI -.->|"Read Status & Reports"| API
    API --> Res
    Res -->|"ACID TX + server clock"| PG
    API <-->|"Claim, Heartbeat, Checkpoint, Op Keys"| WA
    API <-->|"Claim, Heartbeat, Checkpoint, Op Keys"| WB
    WA -->|"Branch, Patch, Tests"| Repo
    WB -->|"Branch, Patch, Tests"| Repo
    Repo -->|"Remediate & Scan"| Gate
    Gate -->|"Gate Verdict"| PR
```

> **Worker-to-Database Isolation:** Remote worker mutations pass through the authenticated Coordinator API so secondary nodes do not require direct PostgreSQL credentials over the network.

### Current Phase 1 Omega Scaffold

The repository currently implements a minimal governed Omega agent execution path:

- **Entry point (`src/index.js`)** — starts an Omega harness via `defineHarness` from `@future-agi/omega-sdk`, selects the platform sandbox via `sandboxFor`, executes the greeter agent, and cleanly shuts down the harness in `finally`.
- **Greeter agent (`src/agents/nightShiftAgent.js`)** — defines `night-shift-greeter` using `harness.defineAgentProcess` scoped to `["fs:runs"]`, writing one timestamped `"hello night shift"` log per run into `OMEGA_RUNS_DIR` (default `runs/`) with `flag: "wx"` so existing files are never overwritten.
- **Windows workspace provider (`src/sandbox/workspaceOnlyProvider.js`)** — selects Omega's built-in `"local"` provider outside Windows and `WorkspaceOnlyProvider` on Windows to avoid an `EPERM` directory-`fsync` error in Omega `1.4.2`. Refuses `exec`, `collectArtifacts`, and deletion outside its base directory.
- **Unit tests (`test/nightShiftAgent.test.js`)** — `node:test` suite verifying Windows-safe filenames, non-overwriting log creation, governed harness execution, platform sandbox selection, and safety refusals.

### Planned Omega Agent Roles

| Role | Responsibility | Tool Boundary |
| --- | --- | --- |
| **Planner** | Decomposes a workflow goal and repository context into ordered tasks with acceptance criteria. | Non-mutating (empty or read-only allowlist) |
| **Executor** | Executes assigned work on an isolated Git branch (with Tirion remediation where configured) and runs tests. | Scoped, idempotency-guarded tools only |
| **Verifier** | Checks diffs, test results, policy rules, and SonarQube Cloud quality-gate verdicts. | Non-mutating; cannot edit code or merge |
| **Reporter** | Builds Markdown and JSON morning reports strictly from persisted PostgreSQL events and artifacts. | Non-mutating; grounded in verified records only |

> **Omega Package Scope:** Official packages are installed from `@future-agi/*` (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, currently pinned at `1.4.2`). Patterns are informed by [`future-agi/omega`](https://github.com/future-agi/omega), specifically `examples/cookbook/39-crash-safe-workflow` and `examples/cookbook/41-nightly-scheduled-agent` (alongside related examples `40` and `42`).

---

## Crash Recovery & Worker Handoff

### Step-by-Step Recovery Flow

1. **Register & claim:** Worker A registers and atomically claims a queued task inside PostgreSQL, receiving a time-bounded lease and a strictly increasing fencing token (e.g., `101`).
2. **Checkpoint write-through:** After each Omega step boundary, Worker A persists a versioned, checksummed checkpoint validated against its active lease and token (`101`) before starting the next step.
3. **Register side effect:** Before running an external side effect, Worker A records a deterministic operation key (`status = 'started'`, `fencing_token = 101`).
4. **Crash or partition:** Worker A stops unexpectedly or loses connectivity; heartbeats and renewals cease.
5. **Health classification:** Evaluated against PostgreSQL `clock_timestamp()`, brief silence marks Worker A `suspect` (warning only); prolonged silence marks it `offline`.
6. **Lease expiry & sweep:** Once `expires_at` passes server time, the stateless Recovery Coordinator expires the lease, validates the latest committed checkpoint (falling back to an earlier valid checkpoint on corruption), and marks orphaned `started` operations `uncertain` for reconciliation or human review (`needs_review`).
7. **Atomic takeover:** Recoverable tasks move to `pending_recovery`. Worker B atomically claims the task, receives a higher fencing token (`102 > 101`), and restores the latest valid checkpoint.
8. **Resume without duplication:** Completed steps are skipped; succeeded operations replay cached results; uncertain operations reconcile before retrying.
9. **Stale worker fencing:** Any delayed write from Worker A carrying token `101` matches zero rows against current token `102`, is logged as `fencing.write_rejected`, and returns `409 Conflict` so the stale runner aborts fail-closed.
10. **Finalize & report:** Worker B commits the final checkpoint, releases the lease, marks the task `succeeded`, and records verified artifacts for the morning report.

### Worker Handoff Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant WA as "Worker A (Primary)"
    participant Coord as "Coordinator"
    participant PG as "PostgreSQL"
    participant WB as "Worker B (Secondary)"

    WA->>Coord: Register worker-a
    WB->>Coord: Register worker-b
    WA->>Coord: Claim task
    Coord->>PG: Lock task and grant lease (token 101, TTL 30s)
    PG-->>Coord: Assigned (token 101)
    Coord-->>WA: Task + fencingToken 101

    WA->>Coord: Commit checkpoint v1 (token 101)
    Coord->>PG: Verify token 101 and store v1
    PG-->>Coord: Committed v1

    WA->>Coord: Start external op (opKey, token 101)
    Note over WA: Crash / SIGKILL / Network partition
    WA--xCoord: Heartbeats and renewals stop

    Coord->>PG: Mark worker-a suspect then offline
    Coord->>PG: Expire lease 101, validate v1, flag op uncertain, set pending_recovery

    WB->>Coord: Claim task
    Coord->>PG: Claim pending_recovery (token 102, TTL 30s)
    PG-->>Coord: Checkpoint v1 + fencingToken 102
    Coord-->>WB: Task + v1 + fencingToken 102

    WB->>Coord: Reconcile opKey (token 102)
    Coord-->>WB: Resolved outcome (replay or safe retry)

    WA->>Coord: Late write (checkpoint v2, token 101)
    Coord->>PG: Compare token 101 vs current 102
    PG-->>Coord: 0 rows updated (rejected)
    Coord->>PG: Record fencing.write_rejected
    Coord-->>WA: 409 Conflict - stale token, abort

    WB->>Coord: Commit checkpoint v2 (token 102)
    Coord->>PG: Verify token 102 and store v2
    WB->>Coord: Complete task (token 102)
    Coord->>PG: Release lease and mark task succeeded
```

### Task & Recovery State Machine

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> leased: "Atomic claim (token++)"
    leased --> running: "Start step"
    running --> checkpointed: "Write-through commit"
    checkpointed --> running: "Next step"
    running --> succeeded: "Verified & lease released"
    running --> lease_expired: "TTL elapsed"
    leased --> lease_expired: "Died before start"
    lease_expired --> recovering: "Recovery sweep"
    recovering --> pending_recovery: "Checkpoint valid & safe"
    recovering --> needs_review: "Uncertain external effect"
    recovering --> failed_terminal: "Max attempts reached"
    pending_recovery --> leased: "Healthy worker claims (token++)"
    needs_review --> pending_recovery: "Human approves resume"
    needs_review --> cancelled: "Human aborts"
    succeeded --> [*]
    failed_terminal --> [*]
    cancelled --> [*]
```

---

## Resilience Engine

Each fault-tolerance concern is isolated in its own module so invariants can be verified independently:

| Module | Purpose | Mechanism |
| --- | --- | --- |
| **Checkpoint Manager** | Save, version, validate, and restore progress. | Monotonic `version` per task, SHA-256 checksum, atomic write + pointer update guarded by fencing token, fallback to the latest valid earlier checkpoint on corruption. |
| **Heartbeat Monitor** | Distinguish brief delays from confirmed failure. | Compared against PostgreSQL `clock_timestamp()`: `healthy` → `suspect` (warning only) → `offline` (recoverable after lease expiry). Planned defaults: `5s` beat, `15s` suspect, `30s` dead. |
| **Lease Manager** | Enforce temporary exclusive ownership. | Atomic claim via `FOR UPDATE SKIP LOCKED`, partial unique index limiting one `active` lease per task, periodic renewal, self-fencing abort on failed renewal. Planned default TTL: `30s`. |
| **Fencing Token Manager** | Block stale writes from outdated workers. | Globally monotonic PostgreSQL `BIGINT` sequence (`fencing_token_seq`). Every state write, checkpoint, and completion validates `current_fencing_token` and an unexpired lease. |
| **Recovery Coordinator** | Detect abandoned work and coordinate resume. | Stateless periodic loop (planned default: `5s` sweep). Restart loses zero state because PostgreSQL holds all leases, checkpoints, and operation records. |
| **Idempotency Manager** | Prevent duplicate side effects. | `UNIQUE` deterministic `operation_key` written as `started` before external calls and `succeeded` with results afterward; orphaned `started` rows move to reconciliation or `needs_review`. |
| **Event Ledger** | Audit execution history with real timestamps. | Append-only `execution_events` table with monotonic `seq_id`, PostgreSQL `clock_timestamp()`, actor/task/token attribution, secret-redacted payloads, and planned SHA-256 hash chaining. |

### Planned PostgreSQL Tables

`workflow_schedules`, `workflows`, `tasks`, `workers`, `worker_leases`, `checkpoints`, `operations`, `artifacts`, and `execution_events`.

All lease timeouts and heartbeat ages are evaluated using PostgreSQL `clock_timestamp()` to eliminate worker clock-skew split-brain risks.

### Delivery Guarantee: At-Least-Once with Effectively-Once Outcomes

A worker can complete a third-party call (Git API, CI trigger, LLM request) and crash before persisting the acknowledgment. Without distributed two-phase commit across arbitrary external systems, literal **exactly-once** execution cannot be guaranteed.

Vigilante therefore targets:

1. **At-least-once execution** — an in-flight step interrupted by a crash may run again after recovery.
2. **Effectively-once durable outcomes** — succeeded operations replay from persisted results without re-running, external calls carry idempotency keys where supported, and orphaned in-flight operations reconcile or pause for `needs_review` instead of duplicating irreversible actions.

---

## How a night runs

The Planner writes one task per file. A worker claims a task, makes a fresh worktree and fixes the file. The Verifier then runs the tests, waits for the SonarQube analysis of the pushed commit, and opens a draft PR only when the quality gate passes and each issue is gone. A human approves every merge in the morning. Two things keep the model cost of a night low, and neither weakens a check:

- **Free autofix first.** On the first attempt, when every issue of a task has an `autofix` entry in `config/rules.json` (for example `S3504` maps to the ESLint rules `no-var` and `prefer-const`), the worker runs the target repo's own ESLint `--fix` on the file. If the file changed and the diff guard passes, it is committed and pushed like any other fix. If not, the file is restored and Tirion fixes it. A repair attempt always uses Tirion.
- **A lean Tirion run.** The prompt carries a numbered excerpt of the file around each issue and does not ask for a test run. Tirion starts without subagents and without memory saving, with a cap on model requests (`TIRION_MAX_REQUESTS`) and a low reasoning effort (`TIRION_REASONING_EFFORT`). A run stopped by the cap counts as a failed attempt.

The Verifier and the diff guard judge every fix the same way, whoever made it.

### Token use

The morning report has a "Token use" section with:

- the number of Tirion runs;
- input and output tokens, and the cost;
- tokens per verified fix (tokens of the night divided by the tasks that ended `done`);
- how many tasks the autofix fixed with zero tokens.

---

## If the machine goes away

A laptop that shuts down, sleeps or loses power takes every process with it: the control process, both workers, Tirion, git. The night is built to survive that and to say so honestly.

**What happens**

1. Nothing is lost that was already in PostgreSQL. A worker's lease ran out while the machine was away, so when it is back the tasks are claimed again, and a task that had reached step `pushed` is taken over from there, with no second Tirion run and no second PR. A worker that wakes up with an old ticket is fenced.
2. With the Docker deployment (below) every service has `restart: unless-stopped`, so everything starts by itself when Docker starts again. Without it, systemd units restart the same way.
3. The control process writes a beat (database time) to the one-row table `control_beat` on every pass. If the previous beat is older than `OUTAGE_SECONDS` (default 120, 60 to 86400), it records one `outage` event for each running job, with `{ from, to, seconds }`. An outage that crossed the end of the window is still recorded; the window check then stops the job as it always does.

**What the morning report shows**

- `report.md` has an **Outages** section: each outage with its start, end and minutes, and the total downtime.
- **Longest unattended stretch**: the longest span of the job's run with no outage in it. This is the span the 6-hour rule is judged on.
- `timeline.md` lists the outages in time order with all other events.
- `npm run status -- <job>` has one line: the number of outages and the total downtime.

If the machine never ran during part of the night, the report says so; the stretch before and after the gap is not counted as one run.

---

## Technology Stack

| Layer | Current / Planned | Notes |
| --- | --- | --- |
| **Language & Runtime** | JavaScript (ESM) / Node.js `>=22.18.0` *(current)*; TypeScript *(planned)* | Matches Omega's Node.js engine requirement. |
| **Agent Framework** | Future AGI Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` `1.4.2`) | Core execution framework and scoped memory. |
| **Database** | PostgreSQL *(planned; Docker Compose drafted)* | ACID transactions, `FOR UPDATE SKIP LOCKED`, partial unique indexes, monotonic sequences, authoritative clock. |
| **Control Plane API** | Fastify *(planned)* | Lightweight modular-monolith HTTP API. |
| **Validation** | Zod *(planned)* | Runtime contract validation for APIs, checkpoints, agent outputs, and config. |
| **Testing** | `node:test` + experimental coverage *(current)*; Vitest *(planned)* | Phase 1 scaffold generates `coverage/lcov.info` with zero extra test dependencies. |
| **Containers** | Docker Compose *(drafted)* | Reproducible local PostgreSQL instance. |
| **CI / Collaboration** | GitHub & GitHub Actions *(CI planned)* | Build, lint, test, integration checks, and draft PR flow. |
| **Coding & Remediation** | Sonar Tirion | Primary coding tool for hackathon development and planned remediation hook. |
| **Quality Gate** | SonarQube Cloud | Enforced static analysis and security gate on `main`. |
| **Optional Dashboard** | Next.js *(deferred to Phase 5)* | Read-only monitoring and morning report UI, built only if time permits after core gates pass. |

---

## Repository Structure

### Current (Phase 1 Scaffold)

```text
.
├── src/
│   ├── agents/
│   │   └── nightShiftAgent.js       # Governed night-shift-greeter Omega agent
│   ├── sandbox/
│   │   └── workspaceOnlyProvider.js # Windows-safe workspace-only sandbox provider
│   └── index.js                     # Harness entry point
├── test/
│   └── nightShiftAgent.test.js      # node:test unit suite
├── runs/                            # Timestamped output logs written by the greeter
├── .omega/                          # Runtime Omega harness state (git-ignored)
├── coverage/                        # Test coverage output (git-ignored)
├── .env.example                     # Secret-free configuration template
├── .gitignore
├── .npmrc
├── docker-compose.yml               # Local PostgreSQL service definition
├── package.json
├── package-lock.json
├── pnpm-workspace.yaml
├── sonar-project.properties         # Phase 1 SonarQube Cloud config
├── LICENSE
└── README.md
```

### Planned Target Layout

```text
vigilante/                           # [PLANNED]
├── apps/
│   ├── coordinator/                 # Control plane API + stateless Recovery Coordinator
│   ├── worker/                      # Standalone Omega worker CLI (Worker A / B / N)
│   └── dashboard/                   # Optional Next.js UI (deferred to Phase 5)
├── packages/
│   ├── contracts/                   # Shared Zod schemas, DTOs, state enums, errors
│   ├── persistence/                 # PostgreSQL pool, migrations, repositories
│   ├── resilience/                  # 7 independent resilience modules
│   ├── agents/                      # Planner, Executor, Verifier, Reporter specs
│   ├── quality/                     # Tirion adapter, test runner, Sonar client, PR guard
│   └── observability/               # Structured logger, redaction, morning report builder
├── db/migrations/                   # Ordered forward-only SQL migrations
├── docs/
│   ├── architecture/                # System, worker, data flow, recovery, DB, security
│   ├── adr/                         # Architecture Decision Records
│   ├── evidence/                    # Verified drill outputs and run logs (Phase 6)
│   ├── recovery-protocol.md
│   ├── api.md
│   ├── testing.md
│   └── AI_TOOLS.md
├── scripts/                         # Migration, restart demo, handoff demo, 6h soak runner
├── tests/
│   ├── integration/                 # Real PostgreSQL concurrency & constraint tests
│   └── chaos/                       # SIGKILL, partition, corruption & handoff drills
└── .github/workflows/               # CI and SonarQube Cloud quality-gate workflows
```

---

## Development Roadmap

| Phase | Milestone | Scope & Exit Criteria | Status |
| --- | --- | --- | --- |
| **0** | **Audit & Planning** | Repository/toolchain audit, Omega cookbook review (`39`, `40`, `41`, `42`), architecture, diagrams, schema proposal, recovery protocol, risks, and test plan. | Completed |
| **1** | **Architecture Freeze & Omega Scaffold** | Repository configuration, `@future-agi/omega-*` setup, `night-shift-greeter` scaffold, Windows sandbox provider, unit tests, SonarQube config, and frozen architecture docs/ADRs. | In progress |
| **2** | **Core Execution Engine** | PostgreSQL migrations/repositories, Zod contracts, Planner/Executor/Verifier/Reporter orchestration, and Coordinator workflow API. | Planned |
| **3** | **Resilience Engine** | All 7 resilience modules, write-through checkpointing, fail-closed fencing, heartbeat classification, and Recovery Coordinator. | Planned |
| **4** | **Distributed Worker Handoff** | Standalone worker CLI, graceful drain and self-fencing abort, Worker A → Worker B failover, operation reconciliation, and partition tests. | Planned |
| **5** | **Quality, Reporting & Observability** | Tirion adapter, structured logs, Morning Report generator, GitHub Actions CI, SonarQube Cloud quality gate, human-gated PR helper, and optional Next.js dashboard. | Planned |
| **6** | **Failure Testing & Validation** | Full unit/integration/chaos suites, recorded same-process restart and dual-worker pull-the-plug drills, and a genuine ≥ 6-hour unattended run with real timestamps. | Planned |

---

## Testing & Reliability

No fabricated metrics, fake logs, or skipped quality checks are permitted. Planned verification spans five tiers:

| Tier | Scope | Status |
| --- | --- | --- |
| **Unit Tests** | Greeter filenames, non-overwrite writes, harness execution, platform sandbox selection, provider safety refusals (`node:test`). Expanding to state transitions, Zod schemas, checksums, redaction, and report formatting. | Phase 1 scaffold implemented; broader suite planned |
| **PostgreSQL Integration** | Concurrent task claiming, partial unique lease index, monotonic fencing tokens across restarts, checkpoint versioning, append-only ledger, `clock_timestamp()` expiry. | Planned |
| **Failure Injection** | Interrupted checkpoint TX rollback, corrupt checkpoint fallback, `suspect` vs `offline` timing, network partition beyond lease TTL, Recovery Coordinator restart, duplicate operation reconciliation. | Planned |
| **Pull-the-Plug Drills** | (1) Same-process restart from checkpoint. (2) Dual-worker handoff: Worker A killed mid-run → lease expires → Worker B claims with higher token → restores checkpoint → completes without repeating finished steps → stale Worker A writes rejected. | Planned |
| **Six-Hour Unattended Run** | Real scheduled run ≥ 6 hours with a live configured LLM provider and PostgreSQL producing genuine timestamped events, checkpoints, and a Morning Report (never substituted with scripted CI models). | Planned |

---

## Getting Started

> The commands below run the **current Phase 1 scaffold only**. Distributed infrastructure (Coordinator API, PostgreSQL migrations, independent workers) is not yet operational.

### Prerequisites

- **Node.js** `>= 22.18.0`
- **npm**
- **Git**

### Setup

```powershell
git clone <repository-url>
cd vigilante
npm install
Copy-Item .env.example .env
```

*(Editing `.env` is optional for the Phase 1 scaffold—set `OMEGA_RUNS_DIR` or `OMEGA_HARNESS_DIR` only if overriding defaults. Never commit credentials or secrets.)*

### Run the Scaffold Agent

```powershell
npm start
```

Starts `night-shift-greeter` via the Omega harness (loading `.env` if present with `--env-file-if-exists=.env`) and writes a timestamped file under `runs/`:

```text
[<ISO-8601-timestamp>] hello night shift
```

### Running the night in Docker

The `night` compose profile runs the whole night in containers that restart by themselves: `migrate` (one shot), `control`, `worker-a` and `worker-b`. `docker compose up -d postgres` still starts only PostgreSQL.

1. Fill in `.env` (copy `.env.example`): the SonarQube and GitHub settings, `GITHUB_REPO`, `JOB_ID`. The compose file sets `DATABASE_URL`, `WORKER_ID`, `TARGET_REPO_DIR` and `TIRION_HOME` for each container, so those lines in `.env` are ignored.
2. Start everything:

   ```bash
   docker compose --profile night up -d --build
   ```

   Each worker clones `GITHUB_REPO` into its own volume on first start and runs `npm ci` in it. Each also has its own volume for the Tirion home, so run `tirion vortex setup` and log in once per worker, for example `docker compose exec worker-a tirion vortex setup`. Credentials and checkouts then survive a restart.
3. Submit and start the job from the host: `npm run submit -- <repo>`, then `npm run start -- <job>`.
4. **Keep the host from sleeping** (power settings: never sleep while plugged in). If it sleeps or loses power anyway, see [If the machine goes away](#if-the-machine-goes-away). Set **Docker Desktop to start at sign-in**, so the containers come back after a reboot.
5. Watch it: `docker compose --profile night logs -f`, and `npm run status -- <job>`. Logs also go to `./runs`.
6. Stop it: `npm run stop -- <job>` ends the night early and the control process writes the report. `docker compose --profile night stop` stops the containers (the workers get 70 seconds to finish their step); `docker compose --profile night down` removes them and keeps the volumes.

Demo: `scripts/docker-pull-the-plug.sh` waits until a task of `worker-a` reaches step `pushed`, runs `docker kill` on its container, waits for `worker-b`'s takeover event, prints the task's events and starts `worker-a` again.

### Run Tests & Coverage

```powershell
npm test
npm run coverage
```

`npm run coverage` writes `coverage/lcov.info` using Node's `--experimental-test-coverage` flag.

### SonarQube Configuration

`sonar-project.properties` currently targets:

- **Sources:** `src`
- **Tests:** `test`
- **Coverage:** `coverage/lcov.info`

Run `npm run coverage` before scanning. Live cloud analysis requires valid SonarQube Cloud organization, project key, and token configuration stored securely outside Git.

### Windows Compatibility

Omega `1.4.2`'s built-in local sandbox `fsync`s workspace directories during ownership tracking, which Windows rejects with `EPERM`.

- **Windows (`win32`):** uses `WorkspaceOnlyProvider` (`src/sandbox/workspaceOnlyProvider.js`) to manage workspace folders under `<harnessDir>/workspaces` (default `.omega/night-shift/workspaces`) while refusing governed execution (`ctx.exec`, `ctx.verify`, and `ctx.artifacts.store`).
- **Linux, macOS, and WSL:** uses Omega's built-in `"local"` sandbox provider.

For full governed execution on Windows, run inside **WSL** or a Linux environment.

---

## Project Status

| Area | Status | Notes |
| --- | --- | --- |
| Audit & toolchain review | Completed | Repository, tooling, and Omega package metadata reviewed. |
| Architecture & recovery design (Phase 0) | Completed | Modular monolith, PostgreSQL, independent workers, 7 resilience modules, and test strategy defined. |
| Initial Omega scaffold | Implemented | `night-shift-greeter`, harness integration, Windows `WorkspaceOnlyProvider`, and `node:test` suite. |
| Architecture freeze & docs (Phase 1) | In progress | Remaining docs, ADRs, Omega contract checks, and aligning legacy identifiers to `Vigilante`. |
| Coordinator API & PostgreSQL (Phase 2) | Not started | Planned. |
| Resilience Engine (Phase 3) | Not started | Planned. |
| Dual-worker handoff (Phase 4) | Not started | Planned. |
| Tirion, SonarQube CI & Morning Reports (Phase 5) | Not started | Planned. |
| Optional Next.js dashboard (Phase 5) | Deferred | Only if time permits after core resilience and quality gates pass. |
| Pull-the-plug drills & 6-hour run (Phase 6) | Not started | No verified distributed recovery or overnight soak logs exist yet. |

---

## Security & Quality Principles

- **Secrets hygiene:** `.env`, keys, tokens, and credentials are never committed; persisted checkpoints and event payloads will be redacted prior to storage.
- **Least-privilege agents:** Planner, Verifier, and Reporter roles are explicitly restricted from mutating tools; Executor tools stay confined to isolated task branches.
- **Quality-gate integrity:** SonarQube Cloud quality gates on `main` must pass genuinely—rules are never weakened or bypassed.
- **Human merge authority:** Autonomous workflows prepare verified branches and draft PRs; human review and approval are mandatory before merge.
- **Tooling transparency:** Tirion is the primary coding tool for the hackathon submission; assisting AI coding tools will be documented in `docs/AI_TOOLS.md`.

---

## Contributing & License

### Contributing

Full contributor guides (`CONTRIBUTING.md`), branch protection rules, and PR checklists will be added alongside CI and SonarQube Cloud configuration. Expected norms:

- Keep changes modular, strongly typed, and tested.
- Never commit secrets, credentials, or fabricated execution evidence.
- Pass CI and the SonarQube Cloud quality gate before requesting human review.
- Never force-push or overwrite existing history without explicit approval.

### Contributors

- **Maintainers:** *Vigilante team (to be listed).*
- **Hackathon:** WeMakeDevs NightShift Hackathon 2026.

### License

The repository includes an MIT [LICENSE](LICENSE) file. `package.json` currently sets `"license": "UNLICENSED"` and should be aligned with the repository's intended license before public release.

---

*Built for the WeMakeDevs NightShift Hackathon 2026.*
