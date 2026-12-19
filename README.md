# SHARIK-LAYLA

**A crash-resilient, distributed autonomous developer-workflow platform powered by Future AGI's Omega and Sonar's Tirion.**

> **Execution can be interrupted. Progress must remain recoverable.**

SHARIK-LAYLA is an engineering project being developed for the **WeMakeDevs NightShift Hackathon 2026**. Its goal is to let developers hand off routine software engineering tasks overnight, run them through coordinated Omega agents across independent worker nodes, survive process or machine interruptions without losing progress or blindly repeating side effects, verify resulting changes through Tirion and SonarQube Cloud, and produce an auditable morning report alongside pull-request-ready changes awaiting human approval.

> **Development Status:** Phase 0 architecture and planning are complete. Phase 1 has an initial Omega agent scaffold, including the `night-shift-greeter`, harness integration, a Windows-compatible workspace provider, and basic tests. The distributed Coordinator API, PostgreSQL persistence, checkpointing, leases, fencing, worker handoff, and automated recovery system remain planned and are not yet implemented or operational.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Key Capabilities](#key-capabilities)
- [System Architecture](#system-architecture)
- [Crash Recovery Workflow](#crash-recovery-workflow)
- [Resilience Design](#resilience-design)
- [Technology Stack](#technology-stack)
- [Repository Structure](#repository-structure)
- [Development Roadmap](#development-roadmap)
- [Testing and Reliability](#testing-and-reliability)
- [Getting Started](#getting-started)
- [Project Status](#project-status)
- [Security and Quality Principles](#security-and-quality-principles)
- [Contributing and License](#contributing-and-license)

---

## Project Overview

### What SHARIK-LAYLA Is

SHARIK-LAYLA is a distributed overnight coding-agent platform designed around a modular-monolith Coordinator API, a PostgreSQL authoritative state store, and independently deployable worker processes that execute multi-step developer workflows using **Future AGI's Omega** framework.

### The Problem It Solves

Long-running autonomous developer workflows (triage, targeted bug remediation, test fixes, maintenance sweeps, and morning digest generation) fail in predictable real-world ways:

- Worker processes crash, hang, or lose power mid-execution.
- Network interruptions isolate a worker while another node assumes responsibility.
- Naive retries repeat completed work or duplicate irreversible external side effects (such as creating duplicate pull requests or re-running non-idempotent mutations).
- In-memory workflow state disappears on restart, leaving no reliable audit trail of what actually ran.
- Unchecked autonomous edits risk introducing regressions, leaking secrets, or bypassing code-quality checks.

### Core Philosophy and Intended Outcomes

- **Recoverable by design:** Execution can stop unexpectedly at any step; durable state in PostgreSQL lets work resume from the last valid checkpoint rather than starting over.
- **No split-brain writes:** Ownership is governed by time-bounded leases and strictly increasing fencing tokens validated atomically at the database layer.
- **Honest delivery semantics:** Rather than promising impossible exactly-once execution across arbitrary external systems, SHARIK-LAYLA targets **at-least-once task execution with effectively-once outcomes** through idempotency keys and reconciliation.
- **Human-in-the-loop delivery:** Autonomous workflows prepare verified branches, artifacts, and morning reports; they do not bypass quality gates or silently merge code into `main`.
- **Evidence over claims:** Execution events are designed to carry genuine database timestamps so recovery drills, quality-gate results, and overnight runs can be independently audited.

---

## Key Capabilities

The following capabilities represent the **target system design** being developed across Phases 2–6. They are not all implemented in the current Phase 1 scaffold.

- **Autonomous developer workflows:** Multi-step overnight engineering workflows orchestrated through Omega with separated Planner, Executor, Verifier, and Reporter agent responsibilities.
- **Durable checkpoints:** Versioned, checksummed progress snapshots persisted transactionally after workflow step boundaries so interrupted runs resume from the last valid state.
- **Independent worker processes:** Deployable worker nodes (e.g., Worker A on a primary machine, Worker B on a secondary machine) decoupled from the control plane and communicating through explicit API boundaries.
- **Heartbeats and worker health monitoring:** Periodic worker heartbeats evaluated against PostgreSQL server time, distinguishing transient delays (`suspect`) from confirmed failure (`offline`).
- **Leases and atomic task claiming:** Time-bounded exclusive task ownership granted via atomic database locking (`FOR UPDATE SKIP LOCKED`) and guarded by a partial unique active-lease constraint.
- **Fencing tokens to reject stale workers:** Monotonically increasing tokens issued on every lease grant and reassignment; writes from any outdated worker carrying an older token are rejected before corrupting newer progress.
- **Idempotency and duplicate-operation prevention:** Stable operation identifiers persisted before external side effects, enabling safe replay of succeeded operations and explicit reconciliation of uncertain in-flight operations.
- **Automatic recovery and worker handoff:** Stateless recovery orchestration that expires abandoned leases, validates checkpoints, flags unsafe uncertain operations for review, and returns recoverable tasks for another healthy worker to claim.
- **Auditable event history:** Append-only, timestamped Event Ledger capturing workflow transitions, worker health changes, lease lifecycle events, checkpoint commits, fencing rejections, and recovery outcomes (with planned hash chaining for tamper detection).
- **Quality verification and human-reviewed delivery:** Intended workflow integration with **Tirion** for code generation/remediation, **SonarQube Cloud** for automated quality-gate enforcement, automated tests, and draft pull requests requiring human approval before merge.

The current implementation establishes the initial Omega agent execution scaffold. The distributed capabilities above remain part of the target architecture.

---

## System Architecture

SHARIK-LAYLA intentionally starts with a **modular monolith** for the Coordinator control plane and **independently deployable worker processes**, avoiding unnecessary operational complexity (no Kubernetes, Kafka, Redis, or microservice sprawl in the initial architecture).

### Architectural Separation

| Component | Responsibility | State Authority |
| --- | --- | --- |
| **Coordinator API (Control Plane)** | Modular HTTP API (planned with Fastify) handling workflow submission, scheduling, worker registration, heartbeats, atomic task claiming, lease renewal, checkpoint commits, operation tracking, and report/event queries. Hosts the stateless Recovery Coordinator sweep loop. | Delegates all authoritative state to PostgreSQL. |
| **PostgreSQL (Authoritative Persistence)** | Single source of truth for workflows, tasks, workers, leases, fencing token sequence, checkpoints, external operation records, artifacts, and append-only execution events. Server time (`clock_timestamp()`) is authoritative for lease expiry and heartbeat age. | **Authoritative.** |
| **Independent Worker Processes** | Separate Node.js processes (Worker A, Worker B, ... N) that register with the Coordinator, claim tasks, maintain heartbeats/lease renewals, execute Omega agent workflows, invoke least-privilege tools, and persist progress through API-mediated calls. | **Non-authoritative.** Never holds the sole copy of workflow progress in memory. |
| **Omega Agent Layer** | Executes clearly separated agent roles via Future AGI's Omega packages (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`): **Planner**, **Executor**, **Verifier**, and **Reporter**, with explicit least-privilege tool allowlists. | Checkpoints and outcomes persisted through the Coordinator to PostgreSQL. |
| **Resilience Engine** | Seven focused modules isolating durability and fault-tolerance concerns: Checkpoint Manager, Heartbeat Monitor, Lease Manager, Fencing Token Manager, Recovery Coordinator, Idempotency Manager, and Event Ledger. | Backed transactionally by PostgreSQL. |
| **Quality & Delivery Pipeline** | Integrates automated tests, **Tirion** (code generation and remediation), **SonarQube Cloud** (quality-gate verification), and GitHub pull request preparation. Human approval is required prior to merge. | Artifacts and verdicts recorded in PostgreSQL; PRs gated on GitHub. |

### Current Omega Agent Implementation

The initial implementation establishes a basic Omega agent scaffold.

- **Night Shift Greeter:** `src/agents/nightShiftAgent.js` defines the initial agent process.
- **Omega Harness:** The harness manages the agent process and maintains its local process state, memory log, and promotion ledger.
- **Runtime Logging:** The greeter writes timestamped execution logs under `runs/`.
- **Windows Workspace Provider:** `src/sandbox/workspaceOnlyProvider.js` provides a Windows-compatible workspace setup for the current scaffold.

This is an initial integration milestone, not the complete distributed agent system.

### Omega Agent Roles (Planned)

| Agent Role | Responsibility | Intended Tool Boundary |
| --- | --- | --- |
| **Planner Agent** | Decomposes a workflow goal and repository context into ordered developer tasks with acceptance criteria. | Non-mutating (explicitly empty or read-only tool allowlist). |
| **Executor Agent** | Executes the assigned engineering task on an isolated Git branch (with Tirion remediation where configured) and runs automated tests. | Explicitly scoped, idempotency-guarded tools only (branch/patch/test/remediation). |
| **Verifier Agent** | Evaluates diffs, test outcomes, safety constraints, and SonarQube Cloud quality-gate results against policy. | Non-mutating; cannot edit code or merge pull requests. |
| **Reporter Agent** | Produces a structured Morning Report (Markdown and JSON) strictly from persisted execution events, verified outcomes, and recovery history. | Non-mutating; receives verified facts from PostgreSQL rather than inventing metrics. |

> **Note on Omega Packages:** Official packages are published under the `@future-agi/*` scope (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). The current scaffold uses the Omega packages to establish the initial agent execution path. Further API contract verification and integration of the planned agent roles will continue during development. Design patterns are informed by the official [`future-agi/omega`](https://github.com/future-agi/omega) reference repository, particularly `examples/cookbook/39-crash-safe-workflow` and `examples/cookbook/41-nightly-scheduled-agent` (along with the related worker-queue and journaled-saga examples `40` and `42`).

### High-Level Architecture Diagram

The following diagram represents the **target architecture**, not the current Phase 1 implementation.

```mermaid
flowchart TB
    User["Developer / Scheduler"]
    UI["Optional Dashboard (Phase 5)"]

    subgraph ControlPlane["Coordinator API & Resilience Core"]
        direction TB
        API["Coordinator API (Control Plane)"]
        subgraph Services["Control Plane & Resilience Modules"]
            direction LR
            WF["Workflow Service & Scheduler"]
            WReg["Worker Registry & Heartbeat Monitor"]
            Lease["Lease & Fencing Token Manager"]
            RC["Recovery Coordinator"]
            CP["Checkpoint Manager"]
            Evt["Event Ledger"]
        end
        API --> WF
        API --> WReg
        API --> Lease
        RC --> Lease
        RC --> CP
        RC --> Evt
    end

    PG[("PostgreSQL (Authoritative State Store)")]

    subgraph Workers["Independent Worker Processes (Non-Authoritative)"]
        direction LR
        subgraph WorkerA["Worker A (Primary)"]
            direction TB
            WA_Loop["Worker Runtime Loop"]
            WA_Omega["Omega Agents: Planner, Executor, Verifier, Reporter"]
            WA_Mem["Omega Memory (Scoped)"]
            WA_Idem["Idempotency Guard"]
            WA_Loop --> WA_Omega
            WA_Omega --> WA_Mem
            WA_Omega --> WA_Idem
        end
        subgraph WorkerB["Worker B (Secondary)"]
            direction TB
            WB_Loop["Worker Runtime Loop"]
            WB_Omega["Omega Agents: Planner, Executor, Verifier, Reporter"]
            WB_Mem["Omega Memory (Scoped)"]
            WB_Idem["Idempotency Guard"]
            WB_Loop --> WB_Omega
            WB_Omega --> WB_Mem
            WB_Omega --> WB_Idem
        end
    end

    subgraph Delivery["Quality & Delivery Pipeline"]
        direction LR
        Repo["Target Git Repository"]
        Quality["Tirion & SonarQube Cloud"]
        PR["GitHub Draft PR (Human Approval Required)"]
        Repo -->|"Scan & Remediate"| Quality
        Quality -->|"Gate Status"| PR
    end

    User -->|"Submit Workflow"| API
    UI -.->|"Read State & Reports"| API
    WF --> PG
    WReg --> PG
    Lease --> PG
    CP --> PG
    Evt --> PG

    API <-->|"Claim, Heartbeat, Checkpoint (fencingToken)"| WA_Loop
    API <-->|"Claim, Heartbeat, Checkpoint (fencingToken)"| WB_Loop
    WA_Idem <-->|"Operation Keys"| API
    WB_Idem <-->|"Operation Keys"| API

    WA_Omega -->|"Branch, Patch, Tests"| Repo
    WB_Omega -->|"Branch, Patch, Tests"| Repo
```

> **Note on Worker-to-Database Isolation:** The planned design mediates remote worker mutations through the Coordinator API with bearer-token authentication so secondary worker machines do not require direct PostgreSQL credentials exposed over the network.

---

## Crash Recovery Workflow

When a primary worker crashes, loses power, or becomes partitioned mid-workflow, SHARIK-LAYLA is designed to recover cleanly without relying on any in-memory state from the failed node.

The following sequence describes the intended recovery protocol:

1. **Registration and Claim:** Worker A registers with the Coordinator and atomically claims a queued task inside a PostgreSQL transaction. The Coordinator grants a time-bounded lease and issues a globally monotonic fencing token (e.g., `101`).
2. **Execution and Write-Through Checkpointing:** As Omega steps complete, Worker A persists versioned, checksummed checkpoints through the Coordinator before proceeding to the next step. Each write is validated against Worker A's active lease and fencing token (`101`).
3. **Operation Registration:** Before invoking an external side effect, Worker A registers a deterministic operation key (`status = 'started'`, `fencing_token = 101`).
4. **Crash or Partition:** Worker A terminates unexpectedly or stops sending heartbeats and lease renewals.
5. **Health Transition (Delay vs. Failure):** The Heartbeat Monitor evaluates `last_heartbeat_at` against PostgreSQL server time. Short delays move Worker A to `suspect` (warning logged; active lease is not prematurely stolen). Prolonged silence past the dead threshold moves Worker A to `offline`.
6. **Lease Expiration and Recovery Sweep:** Once the lease's `expires_at` passes PostgreSQL's `clock_timestamp()`, the stateless Recovery Coordinator atomically marks the lease `expired`, validates the latest committed checkpoint (falling back to an earlier valid checkpoint if corruption is detected), inspects any `started` operation rows, and marks uncertain external effects for reconciliation or human review (`needs_review`) rather than blindly re-executing irreversible actions.
7. **Atomic Takeover by Worker B:** If the task is safe to resume and within retry limits, it enters `pending_recovery`. Worker B atomically claims it, receives a strictly higher fencing token (`102 > 101`), and restores the latest valid checkpoint.
8. **Resume Without Redoing Completed Work:** Worker B skips completed checkpointed steps, replays already-succeeded operation results or reconciles uncertain ones, and continues remaining execution steps.
9. **Stale Worker Fencing:** If a partitioned Worker A later wakes up and attempts any heartbeat renewal, checkpoint write, operation update, or completion using token `101`, PostgreSQL rejects the stale write (0 rows match the active token `102`), the Event Ledger records the rejected attempt, and Worker A is expected to abort fail-closed rather than continue running.
10. **Completion and Reporting:** Worker B commits the final checkpoint, releases the lease, marks the task `succeeded`, and persists verified events and artifacts for the Morning Report.

### Worker Handoff Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant WA as "Worker A (Primary)"
    participant Coord as "Coordinator + Resilience Engine"
    participant PG as "PostgreSQL"
    participant WB as "Worker B (Secondary)"

    WA->>Coord: Register worker-a
    WB->>Coord: Register worker-b
    WA->>Coord: Claim task
    Coord->>PG: TX lock queued task, grant lease (token=101, TTL=30s)
    PG-->>Coord: task + lease + fencingToken=101
    Coord-->>WA: Task assigned (token=101)

    WA->>Coord: Commit checkpoint v1 (step=1, token=101)
    Coord->>PG: TX verify token=101 and active lease, store v1, append event
    PG-->>Coord: Committed (v1)

    WA->>Coord: Start external op (opKey, token=101)
    Note over WA: Process crash / SIGKILL / network partition
    WA--xCoord: Heartbeats and lease renewals stop

    Coord->>PG: Heartbeat Monitor marks worker-a suspect then offline
    Coord->>PG: Recovery TX expire lease (token=101), validate v1, mark op uncertain, task to pending_recovery

    WB->>Coord: Claim task
    Coord->>PG: TX claim pending_recovery, grant lease (token=102, TTL=30s)
    PG-->>Coord: task + checkpoint v1 + fencingToken=102
    Coord-->>WB: Task assigned (token=102, resume from v1)

    WB->>Coord: Reconcile opKey (token=102)
    Coord-->>WB: Reconciled status (safe replay or retry)

    WA->>Coord: Late stale write (checkpoint v2, token=101)
    Coord->>PG: Check token=101 against current token=102
    PG-->>Coord: 0 rows updated (REJECTED)
    Coord->>PG: Append fencing.write_rejected (worker-a, token=101)
    Coord-->>WA: 409 Conflict - stale fencing token, abort

    WB->>Coord: Commit checkpoint v2 (step=2, token=102)
    Coord->>PG: TX verify token=102, commit v2
    WB->>Coord: Complete task (token=102)
    Coord->>PG: TX release lease, task to succeeded, append task.succeeded
```

---

## Resilience Design

Each resilience responsibility is modeled as an independent module so invariants can be reasoned about and tested in isolation.

| Module | Core Responsibility | Key Design Mechanism |
| --- | --- | --- |
| **Checkpoint Manager** | Save, version, validate, and restore durable workflow progress. | Strictly incrementing checkpoint `version` per task, SHA-256 payload checksum, single-transaction write + pointer update guarded by fencing token, and rollback/fallback to the latest valid earlier checkpoint if corruption is detected. |
| **Heartbeat Monitor** | Track worker liveness and distinguish brief latency from failure. | Periodic worker heartbeats compared against PostgreSQL `clock_timestamp()`. Three-state model: `healthy` → `suspect` (warning only) → `offline` (eligible for recovery after lease expiry). Planned default timings: `5s` heartbeat, `15s` suspect, `30s` dead. |
| **Lease Manager** | Enforce temporary, exclusive ownership of tasks. | Atomic claiming via `FOR UPDATE SKIP LOCKED`, partial unique index allowing at most one `active` lease per task, periodic renewal while alive, and self-fencing abort if renewal fails. Planned default TTL: `30s`. |
| **Fencing Token Manager** | Prevent stale or partitioned workers from overwriting newer progress. | Globally monotonic PostgreSQL `BIGINT` sequence (`fencing_token_seq`). Every state mutation, checkpoint commit, and completion requires matching `current_fencing_token` and an unexpired lease; mismatches are rejected and logged. |
| **Recovery Coordinator** | Detect abandoned work and orchestrate safe resumption. | Stateless periodic loop (planned default: `5s` sweep) inside the Coordinator. Restarting it loses zero state because PostgreSQL holds all leases, checkpoints, and operation records. Validates checkpoints, reconciles uncertain operations, and transitions recoverable tasks to `pending_recovery` (or `needs_review` / `failed_terminal` when unsafe or out of retries). |
| **Idempotency Manager** | Prevent duplicate side effects and surface uncertain external outcomes. | Deterministic `operation_key` with a database `UNIQUE` constraint. Records `started` prior to side-effect execution and `succeeded` with serialized results afterward. Replays cached results on retry; marks orphaned `started` operations as `uncertain` for reconciliation or human review. |
| **Event Ledger** | Maintain an auditable, timestamped history of system execution. | Append-only `execution_events` table with monotonic `seq_id`, PostgreSQL `clock_timestamp()`, actor/worker/task attribution, fencing tokens, secret-redacted JSONB payloads, and planned SHA-256 hash chaining (`prev_hash` / `event_hash`). |

### Planned PostgreSQL Entities

PostgreSQL serves as the authoritative shared store using transactions, check constraints, partial unique indexes, and foreign keys across the planned schema:

`workflow_schedules`, `workflows`, `tasks`, `workers`, `worker_leases`, `checkpoints`, `operations`, `artifacts`, and `execution_events`.

All lease expirations and heartbeat timeout evaluations use PostgreSQL server time (`clock_timestamp()`) rather than worker local clocks to eliminate clock-skew split-brain risks.

### Why At-Least-Once Execution with Effectively-Once Outcomes

In a distributed system interacting with external services (Git hosts, CI APIs, LLM providers, issue trackers), a worker can complete an external call and crash *before* recording the acknowledgment locally. No coordinator or framework can guarantee literal **exactly-once** delivery across arbitrary third-party systems lacking distributed two-phase commit.

SHARIK-LAYLA therefore designs explicitly for:

1. **At-least-once execution:** Any step that was in flight during a crash may execute again upon recovery.
2. **Effectively-once durable outcomes:** Deterministic operation keys allow completed side effects to replay from recorded results without re-execution, while external APIs receive idempotency keys where supported and orphaned in-flight operations transition to explicit reconciliation or human review (`needs_review`) instead of blindly duplicating irreversible actions.

---

## Technology Stack

| Layer | Planned Technology | Rationale |
| --- | --- | --- |
| **Language & Runtime** | JavaScript / Node.js (`>=22.18.0`) for the current scaffold; TypeScript is part of the target architecture. | Matches Omega's Node.js engine requirement while allowing the initial scaffold to establish the execution path. |
| **Agent Framework** | Future AGI Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) | Mandatory execution framework for agent roles, durable workflow step execution, and scoped memory. |
| **Authoritative Database** | PostgreSQL (Docker Compose locally; configurable via `DATABASE_URL` for hosted instances) | Strong ACID transactions, `FOR UPDATE SKIP LOCKED`, partial unique indexes, monotonic sequences, and authoritative server clock (`clock_timestamp()`). |
| **Coordinator API** | Fastify *(planned)* | Lightweight, typed modular-monolith HTTP control plane. |
| **Schema Validation** | Zod *(planned)* | Runtime contract validation for API payloads, checkpoint schemas, agent outputs, and environment configuration. |
| **Testing** | Current scaffold tests; Vitest is planned for broader unit, integration, and failure-injection coverage. | Allows the initial agent scaffold to be tested before the full resilience engine is implemented. |
| **Local Environment** | Docker Compose *(planned for PostgreSQL development)* | Reproducible local PostgreSQL instance without requiring host-level database installation. |
| **Version Control & CI** | GitHub & GitHub Actions | Version control, collaboration, and planned automated build, lint, test, integration, and quality-gate checks. |
| **Coding & Remediation** | Sonar Tirion | Primary coding and remediation tool for the hackathon workflow. |
| **Code Quality Gate** | SonarQube Cloud | Continuous static analysis and security scanning; `main` must pass the real quality gate without weakening rules. |
| **Optional UI** | Next.js *(deferred to Phase 5)* | Read-only monitoring and Morning Report dashboard, built **only** if time permits after core resilience, handoff, and quality gates pass. |

> **Intentionally Excluded (v1):** Kubernetes, Kafka, Redis, and unnecessary microservice decomposition. These add operational complexity without a demonstrated engineering requirement for the initial deployment.

---

## Repository Structure

### Current Repository Structure (Phase 1)

The following files and directories represent the initial implementation scaffold.

```text
SHARIK-LAYLA/
├── src/
│   ├── agents/
│   │   └── nightShiftAgent.js
│   ├── sandbox/
│   │   └── workspaceOnlyProvider.js
│   └── index.js
├── test/
│   └── nightShiftAgent.test.js
├── runs/                       # Generated runtime logs
├── .omega/                     # Local Omega harness state
├── .env.example
├── .gitignore
├── .npmrc
├── package.json
├── package-lock.json
├── pnpm-workspace.yaml
├── docker-compose.yml
├── sonar-project.properties
├── LICENSE
└── README.md
```

The `runs/` and `.omega/` directories contain local runtime-generated data. They are not source-code directories.

### Planned Target Repository Structure

The following directory layout represents the planned modular architecture for subsequent development phases. It is not yet fully implemented.

```text
SHARIK-LAYLA/
├── apps/
│   ├── coordinator/                 # Control plane HTTP API + stateless Recovery Coordinator loop
│   ├── worker/                      # Independently deployable Omega worker process (Worker A / B / N)
│   └── dashboard/                   # Optional Next.js monitoring UI (deferred to Phase 5)
├── packages/
│   ├── contracts/                   # Shared Zod schemas, DTOs, state enums, typed errors
│   ├── persistence/                 # PostgreSQL pool, migrations runner, transactional repositories
│   ├── resilience/                  # 7 independent modules (checkpoint, heartbeat, lease, fencing, recovery, idempotency, event ledger)
│   ├── agents/                      # Omega agent specs (Planner, Executor, Verifier, Reporter) & provider factory
│   ├── quality/                     # Tirion adapter, test runner wrapper, SonarQube Cloud client, PR guard
│   └── observability/               # Structured JSON logger, secret redaction, Morning Report builder
├── db/
│   └── migrations/                  # Ordered forward-only SQL migrations
├── docs/
│   ├── architecture/                # Detailed design docs (system, worker, data flow, recovery, database, security)
│   ├── adr/                         # Architecture Decision Records
│   ├── evidence/                    # Curated genuine run logs & recovery drill outputs (Phase 6)
│   ├── recovery-protocol.md         # Frozen failover & fencing specification
│   ├── api.md                       # Coordinator HTTP API specification
│   ├── testing.md                   # Verification & chaos-testing guide
│   └── AI_TOOLS.md                  # Honest attribution of Tirion and assisting AI coding tools
├── scripts/                         # Migration, restart demo, dual-worker handoff demo, 6-hour soak runner
├── tests/
│   ├── integration/                 # Real PostgreSQL transactional & concurrency tests
│   └── chaos/                       # SIGKILL, network partition, corruption, and handoff drills
├── .github/workflows/               # CI (build/lint/test) and SonarQube Cloud quality-gate workflows
├── docker-compose.yml               # Local PostgreSQL service
├── sonar-project.properties         # SonarQube Cloud configuration
├── .env.example                     # Secret-free configuration template
├── .gitignore
├── LICENSE
└── README.md
```

---

## Development Roadmap

| Phase | Name | Scope & Exit Criteria | Status |
| --- | --- | --- | --- |
| **Phase 0** | **Audit and Planning** | Audit repository state and local toolchain, inspect official Omega cookbook references (`39`, `40`, `41`, `42`), define modular architecture, diagrams, schema proposal, recovery protocol, risk analysis, and test strategy. | Completed |
| **Phase 1** | **Architecture Freeze & Initial Omega Scaffold** | Finalize repository configuration, install and verify `@future-agi/omega-{core,sdk,memory}`, establish the initial Omega agent scaffold, implement the night-shift greeter, add Windows workspace compatibility, and provide basic tests and SonarQube configuration. Continue verifying contracts and freezing detailed architecture documents. | In progress |
| **Phase 2** | **Core Execution Engine** | Implement PostgreSQL migrations and repositories, shared Zod contracts, Omega Planner/Executor/Verifier/Reporter orchestration, and basic Coordinator workflow lifecycle API. Verify happy-path end-to-end execution. | Planned |
| **Phase 3** | **Resilience Engine** | Implement all 7 resilience modules, write-through checkpoint persistence, fail-closed fencing error handling, heartbeat timeout classification, and stateless Recovery Coordinator. Pass same-process restart and DB-level fault tests. | Planned |
| **Phase 4** | **Distributed Worker Handoff** | Deliver standalone Worker CLI (`apps/worker`), graceful drain and self-fencing abort handling, API-mediated Worker A → Worker B failover, operation reconciliation, and network-partition tests. | Planned |
| **Phase 5** | **Quality, Reporting, and Observability** | Integrate Tirion remediation adapter, structured logging, Morning Report artifact generator, GitHub Actions CI, SonarQube Cloud quality gate, human-gated PR helper, and optional Next.js dashboard (if time permits). | Planned |
| **Phase 6** | **Failure Testing and Validation** | Execute full unit, integration, and failure-injection suites; run recorded same-process restart and dual-worker pull-the-plug drills; execute a genuine ≥ 6-hour unattended run with real timestamps; archive curated evidence. | Planned |

---

## Testing and Reliability

The verification strategy prohibits fabricated metrics, fake logs, or skipped quality checks.

The target system will use five testing tiers:

| Tier | Focus | Planned Verification Targets |
| --- | --- | --- |
| **Unit Tests** | Fast, keyless logic (scripted test models strictly for CI) | State-machine transitions, Zod validation, SHA-256 checkpoint checksums, secret redaction, idempotency-key generation, backoff policy, and Morning Report formatting. |
| **PostgreSQL Integration Tests** | Real PostgreSQL transactions & constraints | Concurrent task claiming (N workers racing on 1 task), partial unique active-lease enforcement, monotonic fencing sequence across restarts, checkpoint versioning, append-only Event Ledger integrity, and lease expiration using `clock_timestamp()`. |
| **Failure-Injection Tests** | Controlled faults against live processes & DB | Interrupted checkpoint writes (transaction rollback preserves prior valid checkpoint), corrupt/invalid checkpoint fallback, heartbeat timeout vs. transient network delay (`suspect` vs. `offline`), network partition delay exceeding lease TTL, Recovery Coordinator restart mid-sweep, and duplicate external operation handling/reconciliation. |
| **Worker Crash Recovery Tests (Pull-the-Plug)** | Real OS process termination | (1) **Same-process restart drill:** terminate mid-workflow, restart, confirm resumed execution skips completed steps. (2) **Dual-worker handoff drill:** Worker A runs multi-step workflow and commits checkpoints → Worker A is killed unexpectedly → lease expires → Worker B claims with a higher fencing token → restores checkpoint → completes remaining work → verifies completed work was not repeated and stale Worker A writes are rejected. |
| **Six-Hour Unattended Run** | Real live execution (Phase 6) | Scheduled overnight execution for at least six continuous hours using a real configured LLM provider and PostgreSQL, producing genuine timestamped events, checkpoints, worker heartbeats, verification outputs, and a Morning Report. Automated CI scripted models will **never** be used to substitute for this live run. |

The current Phase 1 scaffold includes basic tests for the initial greeter. The broader integration, failure-injection, worker handoff, and unattended-run tests remain planned.

---

## Getting Started

### Current Phase 1 Scaffold

The repository currently includes a basic Omega agent scaffold. You can install dependencies, run the night-shift greeter, and execute its tests locally.

### Prerequisites

- **Node.js** `>= 22.18.0`
- **npm**
- **Git**

### Installation

```powershell
git clone https://github.com/S-BIT06/SHARIK-LAYLA.git
cd SHARIK-LAYLA
npm install
Copy-Item .env.example .env
```

The `.env` file is optional. Edit it only if you need to customize local settings. Never commit real credentials or secrets.

### Run the Agent

```powershell
npm run greeter
```

(`npm start` now starts a night: `npm run start -- <job>`; see the control commands in docs/ARCHITECTURE.md section 4.)

The `night-shift-greeter` runs through the Omega harness and writes a timestamped log under `runs/`.

Example output:

```text
[2026-12-17T23:45:06.789Z] hello night shift
```

### Run Tests

```powershell
npm test
npm run coverage
```

The coverage command generates `coverage/lcov.info` for SonarQube analysis.

### SonarQube Configuration

The root `sonar-project.properties` file contains the current Phase 1 configuration.

It targets:

- Sources: `src`
- Tests: `test`
- Coverage report: `coverage/lcov.info`

Run the coverage command before executing a SonarQube scan.

A valid SonarQube Cloud organization, project key, and token configuration are required for an actual cloud analysis. Tokens must never be committed to Git.

### Windows Compatibility

Omega 1.4.2's built-in local sandbox encounters a Windows `EPERM` issue when syncing workspace directories.

The current Windows implementation uses `WorkspaceOnlyProvider` (`src/sandbox/workspaceOnlyProvider.js`) to create workspace folders under `.omega/night-shift/workspaces`, but it refuses governed execution commands (`ctx.exec`, `ctx.verify`, and `ctx.artifacts.store`).

Other supported platforms use Omega's local sandbox provider.

For full governed execution on Windows, use **WSL** or a supported Linux environment.

### Planned Infrastructure

The following components are not yet operational:

- PostgreSQL-backed workflow persistence
- Coordinator API and independent worker processes
- Durable checkpoints, leases, and fencing tokens
- Automatic crash recovery and worker handoff
- Full Tirion remediation and SonarQube quality-gate integration
- Morning Report generation and the optional dashboard

These will be implemented and verified in subsequent development phases.

---

## Project Status

| Area | Status | Notes |
| --- | --- | --- |
| Existing repository & toolchain audit | Completed | Repository and local toolchain audited. |
| High-level architecture & recovery design (Phase 0) | Completed | Modular monolith, PostgreSQL, independent workers, seven resilience modules, and test strategy documented. |
| Initial Omega agent scaffold | Implemented | Night-shift greeter, Omega harness integration, Windows workspace provider, and basic tests added. |
| Architecture freeze & contract verification (Phase 1) | In progress | Repository configuration, Omega integration, and architecture documentation being finalized. |
| Coordinator API & PostgreSQL persistence (Phase 2) | Not started | Planned. |
| Resilience Engine (Phase 3) | Not started | Planned. |
| Distributed Worker A/B handoff (Phase 4) | Not started | Planned. |
| Tirion adapter, SonarQube Cloud CI & Morning Reports (Phase 5) | Not started | Planned. |
| Optional Next.js monitoring dashboard (Phase 5) | Deferred | Conditional on completion of core resilience, handoff, and quality gates. |
| Failure-injection suite, pull-the-plug drills & six-hour run (Phase 6) | Not started | No verified results, benchmarks, or run logs exist yet. |

---

## Security and Quality Principles

- **Secrets hygiene:** Credentials, API keys, tokens, and `.env` files are never committed to Git. Persisted checkpoints, artifacts, and event payloads will undergo secret redaction prior to storage.
- **Least-privilege agents:** Non-mutating agents (Planner, Verifier, Reporter) are explicitly restricted from mutating tools; Executor tools operate only on isolated task branches.
- **Quality-gate integrity:** SonarQube Cloud quality gates on `main` must pass genuinely; rules and gates are never weakened or bypassed.
- **Human merge authority:** Autonomous workflows prepare verified branches and draft pull requests. Human review and approval are mandatory before merging into `main`.
- **Tooling transparency:** Tirion serves as the primary coding tool for the hackathon submission. Any assisting AI coding tools used during planning, documentation, or development will be documented transparently once `docs/AI_TOOLS.md` is added.

---

## Contributing and License

### Contributing

Contribution guidelines (`CONTRIBUTING.md`), branch-protection rules, issue templates, and PR checklists will be finalized alongside the CI and SonarQube Cloud setup in subsequent phases.

Expected contributor norms:

- Keep changes modular, strongly typed, and accompanied by tests.
- Never commit secrets, personal credentials, or fabricated execution evidence.
- Ensure CI checks and the SonarQube Cloud quality gate pass before requesting human review.
- Never force-push or overwrite existing history without explicit team approval.

### Contributors

- **Team / Maintainers:** *To be finalized (`S-BIT06/SHARIK-LAYLA` contributors).*
- **Hackathon:** WeMakeDevs NightShift Hackathon 2026.

### License

The repository includes a `LICENSE` file. Refer to that file for the applicable license terms.

---

*Built with deliberate engineering discipline for the WeMakeDevs NightShift Hackathon 2026.*