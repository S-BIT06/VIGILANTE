// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createJob, setJobStatus } from "../src/shared/db.js";
import {
  collectReport,
  countDuplicateWork,
  countTokenUse,
  formatIstStamp,
  formatUtcStamp,
  renderEventsJsonl,
  renderReport,
  renderTimeline,
  reportDirName,
  writeReport
} from "../src/control/reporter.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const WINDOW_START = new Date("2026-12-20T17:30:00Z"); // 23:00 IST
const WINDOW_END = new Date("2026-12-21T01:30:00Z"); // 07:00 IST
const LEAKED_TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;

/** @param {string|number} taskId @param {string} kind @param {Record<string, any>} detail @returns {any} */
function event(taskId, kind, detail) {
  return { task_id: String(taskId), kind, detail };
}

describe("control/reporter time and name helpers", () => {
  it("formats UTC and IST stamps and names the folder by the IST date of the window start", () => {
    assert.equal(formatUtcStamp(WINDOW_START), "2026-12-20 17:30:00Z");
    assert.equal(formatIstStamp(WINDOW_START), "2026-12-20 23:00:00");
    assert.equal(formatIstStamp(new Date("2026-12-20T18:30:00Z")), "2026-12-21 00:00:00");
    // 19:00 UTC on the 20th is already the 21st in IST.
    assert.equal(reportDirName(/** @type {any} */ ({ id: "9", window_start: new Date("2026-12-20T19:00:00Z") })), "2026-12-21-job9");
    assert.equal(reportDirName(/** @type {any} */ ({ id: "5", window_start: WINDOW_START })), "2026-12-20-job5");
  });
});

describe("control/reporter countDuplicateWork", () => {
  it("is zero when every attempt has one finished run and one PR", () => {
    assert.equal(
      countDuplicateWork([
        event(1, "tirion_run", { kind: "ok", attempt: 1 }),
        event(1, "tirion_run", { kind: "ok", attempt: 2 }),
        event(1, "pr", { result: "opened" }),
        event(2, "pr", { result: "reused" })
      ]),
      0
    );
  });

  it("ignores runs that were cut short by quota, a timeout or the network", () => {
    assert.equal(
      countDuplicateWork([
        event(1, "tirion_run", { kind: "quota", attempt: 1 }),
        event(1, "tirion_run", { kind: "quota", attempt: 1 }),
        event(1, "tirion_run", { kind: "ok", attempt: 1 })
      ]),
      0
    );
  });

  it("counts a task once, however it was duplicated, and counts each task", () => {
    assert.equal(
      countDuplicateWork([
        event(1, "tirion_run", { kind: "ok", attempt: 1 }),
        event(1, "tirion_run", { kind: "ok", attempt: 1 }),
        event(1, "tirion_run", { kind: "ok", attempt: 1 }),
        event(1, "pr", { result: "opened" }),
        event(1, "pr", { result: "opened" }),
        event(2, "pr", { result: "opened" }),
        event(2, "pr", { result: "opened" }),
        { task_id: null, kind: "tirion_run", detail: { kind: "ok", attempt: 1 } }
      ]),
      2
    );
  });
});

/** @param {string} id @param {string} status @param {number} tokens @param {number|string} cost @returns {any} */
function taskRow(id, status, tokens, cost) {
  return { id, status, tokens, cost_usd: cost };
}

describe("control/reporter countTokenUse and the Token use section", () => {
  const tasks = [
    taskRow("1", "done", 1200, "0.5000"),
    taskRow("2", "done", 0, "0"),
    taskRow("3", "needs_human", 800, "0.2500"),
    taskRow("4", "done", 300, "0.1"),
    taskRow("5", "queued", 0, "0")
  ];
  const events = [
    event(1, "tirion_run", { kind: "ok", attempt: 1, tokensIn: 1000, tokensOut: 200, costUsd: 0.5 }),
    event(3, "tirion_run", { kind: "ok", attempt: 1, tokensIn: 500, tokensOut: 100, costUsd: 0.1 }),
    event(3, "tirion_run", { kind: "error", attempt: 2, tokensIn: 150, tokensOut: 50, costUsd: 0.15 }),
    event(4, "tirion_run", { kind: "ok", attempt: 2, tokensIn: 250, tokensOut: 50, costUsd: 0.1 }),
    event(2, "autofix", { rules: ["S3504"], eslintRules: ["no-var"], linesChanged: 2 }),
    // Autofixed first, then repaired by Tirion: it used tokens, so it is not a zero-token fix.
    event(4, "autofix", { rules: ["S3504"], eslintRules: ["no-var"], linesChanged: 2 }),
    // Autofixed but the Verifier failed it and nothing fixed it: not a fix.
    event(3, "autofix", { rules: ["S3504"], eslintRules: ["no-var"], linesChanged: 2 }),
    { task_id: null, kind: "worker_start", detail: {} }
  ];

  it("counts runs, input and output tokens, cost, tokens per verified fix and zero-token autofix tasks", () => {
    const use = countTokenUse(events, tasks);
    assert.equal(use.runs, 4);
    assert.equal(use.inputTokens, 1900);
    assert.equal(use.outputTokens, 400);
    assert.equal(use.totalTokens, 2300);
    assert.ok(Math.abs(use.costUsd - 0.85) < 1e-9);
    assert.equal(use.verifiedFixes, 3);
    assert.equal(use.tokensPerFix, 767);
    assert.equal(use.autofixTasks, 1);
  });

  it("has no tokens per fix when nothing was verified, and ignores events without token details", () => {
    const use = countTokenUse([event(1, "tirion_run", { kind: "ok" })], [taskRow("1", "needs_human", 10, "0.01")]);
    assert.deepEqual(use, { runs: 1, inputTokens: 0, outputTokens: 0, totalTokens: 10, costUsd: 0.01, verifiedFixes: 0, tokensPerFix: null, autofixTasks: 0 });
    assert.deepEqual(countTokenUse([], []), { runs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, verifiedFixes: 0, tokensPerFix: null, autofixTasks: 0 });
  });

  /** @param {ReturnType<typeof countTokenUse>} tokenUse */
  const render = (tokenUse) =>
    renderReport(/** @type {any} */ ({
      job: { id: "1", repo: "owner/async", window_start: WINDOW_START, window_end: WINDOW_END, status: "stopped", stop_reason: null, budget_usd: 10 },
      tasks: [],
      tasksByStatus: {},
      rules: {},
      issueTotals: { found: 0, verifiedFixed: 0, deferred: 0 },
      pullRequests: [],
      needsHuman: [],
      recovery: { takeovers: 0, restarts: 0, chaosKills: 0, fenced: 0 },
      quotaPauses: { count: 0, minutes: 0 },
      outages: { list: [], totalSeconds: 0 },
      unattended: { from: WINDOW_START, to: WINDOW_END, seconds: 28_800 },
      tirion: { runs: tokenUse.runs, tokens: tokenUse.totalTokens, costUsd: tokenUse.costUsd, byModel: {}, fallbacks: 0 },
      tokenUse,
      fixes: [],
      duplicateWork: 0
    }));

  it("renders the Token use section with every measure", () => {
    const text = render(countTokenUse(events, tasks));
    for (const expected of [
      "## Token use",
      "- Tirion runs: 4",
      "- Input tokens: 1900",
      "- Output tokens: 400",
      "- Cost: $0.8500",
      "- Tokens per verified fix (2300 tokens, 3 tasks done): 767",
      "- Tasks fixed by the ESLint autofix with zero tokens: 1"
    ]) {
      assert.ok(text.includes(expected), `missing: ${expected}`);
    }
  });

  it("says n/a for tokens per fix when there was no verified fix", () => {
    assert.match(render(countTokenUse([], [])), /- Tokens per verified fix \(0 tokens, 0 tasks done\): n\/a \(no verified fix\)\n/);
  });
});

/**
 * @param {string} databaseUrl
 */
function suite(databaseUrl) {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let runsDir;
  /** @type {string} */
  let jobId;
  /** @type {string[]} */
  let taskIds;

  /**
   * @param {string} kind
   * @param {string|null} taskId
   * @param {Record<string, any>} detail
   * @param {string} at
   * @param {string} [worker]
   */
  async function addEvent(kind, taskId, detail, at, worker = "worker-a") {
    await db.pool.query(
      "INSERT INTO events (job_id, task_id, worker, ticket, kind, detail, at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)",
      [jobId, taskId, worker, taskId ? 70 : null, kind, JSON.stringify(detail), at]
    );
  }

  before(async () => {
    db = await createIsolatedDatabase(databaseUrl, "reporter_test");
    runsDir = await mkdtemp(path.join(tmpdir(), "reporter-"));
    const job = await createJob(db.pool, { repo: "owner/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 10, answers: {} });
    jobId = job.id;
    await setJobStatus(db.pool, jobId, "stopped", "window_end");
    taskIds = [];
    const rows = [
      ["lib/a.js", "done", "https://github.com/owner/async/pull/1", null, null, 0, 1200, "0.5000"],
      ["lib/b.js", "needs_human", null, "tests_failed", `npm test failed with ${LEAKED_TOKEN} in the output`, 2, 800, "0.2500"],
      ["lib/c.js", "skipped", null, "tirion_skip", null, 0, 0, "0"],
      ["lib/d.js", "queued", null, null, null, 0, 0, "0"]
    ];
    for (const [file, status, pr, reason, error, attempts, tokens, cost] of rows) {
      const { rows: inserted } = await db.pool.query(
        "INSERT INTO tasks (job_id, file, status, pr_url, reason, error, attempts, tokens, cost_usd) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
        [jobId, file, status, pr, reason, error, attempts, tokens, cost]
      );
      taskIds.push(inserted[0].id);
    }
    const issues = [
      ["i1", "S3504", taskIds[0], false, true],
      ["i2", "S3504", taskIds[0], false, true],
      ["i3", "S3504", taskIds[1], false, false],
      ["i4", "S7773", taskIds[2], false, false],
      ["i5", "S3504", null, true, false]
    ];
    for (const [key, rule, taskId, deferred, fixed] of issues) {
      await db.pool.query(
        "INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line, deferred, verified_fixed) VALUES ($1, $2, $3, $4, 'n', 'm', 'lib/a.js', 3, $5, $6)",
        [taskId, jobId, key, rule, deferred, fixed]
      );
    }
    const [a, b] = taskIds;
    await addEvent("worker_start", null, {}, "2026-12-20T17:29:00Z");
    await addEvent("plan", null, { tasks: 4 }, "2026-12-20T17:30:00Z", "control");
    await addEvent("tirion_run", a, { model: "claude_code:m1", kind: "quota", attempt: 1 }, "2026-12-20T17:31:00Z");
    await addEvent("model_fallback", a, { from: "claude_code:m1", to: "gemini:m2" }, "2026-12-20T17:31:01Z");
    await addEvent("tirion_run", a, { model: "gemini:m2", kind: "ok", attempt: 1 }, "2026-12-20T17:35:00Z");
    await addEvent("pause", a, { reason: "quota", delaySec: 30 }, "2026-12-20T17:36:00Z");
    await addEvent("pause", a, { reason: "quota", delaySec: 60 }, "2026-12-20T17:37:00Z");
    await addEvent("pause", a, { reason: "network", delaySec: 600 }, "2026-12-20T17:38:00Z");
    await addEvent("chaos_kill", null, { unit: "sharik-worker" }, "2026-12-20T19:00:00Z", "chaos");
    await addEvent("worker_start", null, {}, "2026-12-20T19:00:07Z");
    await addEvent("takeover", a, { fromStep: "pushed" }, "2026-12-20T19:00:20Z", "worker-b");
    await addEvent("fenced", a, { where: "heartbeat" }, "2026-12-20T19:00:30Z");
    await addEvent("tirion_run", a, { model: "gemini:m2", kind: "ok", attempt: 1 }, "2026-12-20T19:05:00Z");
    await addEvent("tirion_run", b, { model: null, kind: "ok", attempt: 1 }, "2026-12-20T20:00:00Z");
    await addEvent("pr", a, { result: "opened", url: "https://github.com/owner/async/pull/1" }, "2026-12-20T19:10:00Z");
  });

  after(async () => {
    await rm(runsDir, { recursive: true, force: true });
    await db.drop();
  });

  describe("collectReport and renderReport", () => {
    it("counts tasks, issues per rule, pull requests and tasks that need a human, from the database", async () => {
      const data = await collectReport(db.pool, jobId);
      assert.deepEqual(data.tasksByStatus, { queued: 1, running: 0, done: 1, skipped: 1, needs_human: 1 });
      assert.deepEqual(data.issueTotals, { found: 5, verifiedFixed: 2, deferred: 1 });
      assert.deepEqual(data.rules.S3504, { found: 4, verifiedFixed: 2, deferred: 1 });
      assert.deepEqual(data.rules.S7773, { found: 1, verifiedFixed: 0, deferred: 0 });
      assert.deepEqual(data.pullRequests.map((pr) => pr.prUrl), ["https://github.com/owner/async/pull/1"]);
      assert.deepEqual(data.needsHuman.map((t) => [t.file, t.reason, t.attempts]), [["lib/b.js", "tests_failed", 2]]);
    });

    it("derives restarts, takeovers, quota pauses, Tirion usage and duplicate work from events and task rows", async () => {
      const data = await collectReport(db.pool, jobId);
      assert.deepEqual(data.recovery, { takeovers: 1, restarts: 2, chaosKills: 1, fenced: 1 });
      assert.deepEqual(data.quotaPauses, { count: 2, minutes: 1.5 });
      assert.equal(data.tirion.runs, 4);
      assert.equal(data.tirion.tokens, 2000);
      assert.ok(Math.abs(data.tirion.costUsd - 0.75) < 1e-9);
      assert.equal(data.tirion.fallbacks, 1);
      assert.deepEqual(data.tirion.byModel, { "claude_code:m1": 1, "gemini:m2": 2, default: 1 });
      // Task a has two finished runs for attempt 1: that is the duplicate work after the restart.
      assert.equal(data.duplicateWork, 1);
    });

    it("renders every section the morning report promises", async () => {
      const text = renderReport(await collectReport(db.pool, jobId));
      for (const expected of [
        "# Morning report: job",
        "- Window start: 2026-12-20 17:30:00Z / 2026-12-20 23:00:00 IST",
        "- Window end: 2026-12-21 01:30:00Z / 2026-12-21 07:00:00 IST",
        "- Stop reason: window_end",
        "| needs_human | 1 |",
        "| done | 1 |",
        "- Verified fixed (gone on the fix branch): 2",
        "- Deferred (past the per-task limit): 1",
        "| S3504 | 4 | 2 | 1 |",
        "- https://github.com/owner/async/pull/1 (task",
        "reason `tests_failed`, attempts 2",
        "- Takeovers (a worker took over a task from an earlier one): 1",
        "- Quota pauses: 2, 1.5 minutes in total",
        "- Tirion runs: 4 (claude_code:m1: 1, default: 1, gemini:m2: 2)",
        "- Tokens: 2000",
        "- Cost: $0.7500",
        "## Token use",
        "- Tirion runs: 4",
        "Duplicate work after restarts: 1"
      ]) {
        assert.ok(text.includes(expected), `missing: ${expected}`);
      }
      assert.ok(!text.includes("## Summary"));
    });

    it("explains each fix, and puts what needs a person before the fixes", async () => {
      const text = renderReport(await collectReport(db.pool, jobId));
      assert.ok(text.includes("| Issues fixed and verified | 2 of 5 |"));
      assert.ok(text.includes("### 1. lib/a.js"));
      assert.ok(text.includes("- Line 3, rule S3504 (n): m"));
      assert.ok(!text.includes("### 2."), "only finished tasks are fixes");
      assert.ok(text.indexOf("## Needs a human") < text.indexOf("## Fixes in detail"));
    });

    it("says None where a section is empty, and Duplicate work 0 for a quiet job", async () => {
      const quiet = await createJob(db.pool, { repo: "owner/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 5, answers: {} });
      const text = renderReport(await collectReport(db.pool, quiet.id));
      assert.match(text, /## Pull requests\nNone\./);
      assert.match(text, /## Needs a human\nNone\./);
      assert.match(text, /No issues were stored for this job\./);
      assert.match(text, /- Stop reason: none recorded/);
      assert.match(text, /Duplicate work after restarts: 0/);
    });

    it("reports outages, total downtime and the longest unattended stretch, and shows outages in the timeline in time order", async () => {
      const job = await createJob(db.pool, { repo: "owner/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 5, answers: {} });
      const add = (/** @type {string} */ kind, /** @type {Record<string, any>} */ detail, /** @type {string} */ at) =>
        db.pool.query("INSERT INTO events (job_id, worker, kind, detail, at) VALUES ($1, 'control', $2, $3::jsonb, $4)", [job.id, kind, JSON.stringify(detail), at]);
      await add("job_start", {}, "2026-12-20T17:30:00Z");
      // Written later than the event after it, as the control process writes it after the gap.
      await add("outage", { from: "2026-12-20T19:00:00Z", to: "2026-12-20T19:30:00Z", seconds: 1800 }, "2026-12-20T19:30:05Z");
      await add("plan", {}, "2026-12-20T19:30:02Z");
      await add("outage", { from: "2026-12-20T22:00:00Z", to: "2026-12-20T22:15:00Z", seconds: 900 }, "2026-12-20T22:15:05Z");
      await setJobStatus(db.pool, job.id, "stopped", "window_end");
      const data = await collectReport(db.pool, job.id);
      assert.equal(data.outages.list.length, 2);
      assert.equal(data.outages.totalSeconds, 2700);
      // 17:30 to 19:00 is 90 min, 19:30 to 22:00 is 150 min, 22:15 to 01:30 is 195 min.
      assert.equal(data.unattended.seconds, 195 * 60);
      const text = renderReport(data);
      for (const expected of [
        "## Outages",
        "- 2026-12-20 19:00:00Z / 2026-12-21 00:30:00 IST to 2026-12-20 19:30:00Z / 2026-12-21 01:00:00 IST: 30 minutes",
        "- 2026-12-20 22:00:00Z / 2026-12-21 03:30:00 IST to 2026-12-20 22:15:00Z / 2026-12-21 03:45:00 IST: 15 minutes",
        "Total downtime: 45 minutes (2 outages)",
        "## Longest stretch without an outage",
        "- 3 h 15 min (195 minutes), from 2026-12-20 22:15:00Z"
      ]) {
        assert.ok(text.includes(expected), `missing: ${expected}`);
      }
      const lines = renderTimeline(data.events, data.job).split("\n").filter((line) => line.startsWith("- "));
      const kinds = lines.map((line) => line.split(" | ")[2].split(" ")[0]);
      assert.deepEqual(kinds, ["job_start", "plan", "outage", "outage"], "time order, not insertion order");
      assert.ok(lines[2].includes('"seconds":1800'));
    });

    it("says None and counts the whole run as unattended when a job had no outage", async () => {
      const quiet = await createJob(db.pool, { repo: "owner/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 5, answers: {} });
      const data = await collectReport(db.pool, quiet.id);
      assert.deepEqual(data.outages, { list: [], totalSeconds: 0 });
      const text = renderReport(data);
      assert.match(text, /## Outages\nNone\.\n\nTotal downtime: 0 minutes \(0 outages\)/);
      assert.match(text, /- 8 h 0 min \(480 minutes\)/);
    });

    it("ends the run at the stop time and starts it at the job start when they fall inside the window", async () => {
      const job = await createJob(db.pool, { repo: "owner/async", windowStart: WINDOW_START, windowEnd: WINDOW_END, budgetUsd: 5, answers: {} });
      for (const [kind, at] of [["job_start", "2026-12-20T18:00:00Z"], ["job_stopped", "2026-12-20T20:00:00Z"]]) {
        await db.pool.query("INSERT INTO events (job_id, kind, at) VALUES ($1, $2, $3)", [job.id, kind, at]);
      }
      assert.equal((await collectReport(db.pool, job.id)).unattended.seconds, 2 * 3600);
    });

    it("rejects an unknown job", async () => {
      await assert.rejects(collectReport(db.pool, "999999"), /Job 999999 not found/);
    });

    it("escapes table separators in rule names and adds a model summary when one is given", async () => {
      const data = await collectReport(db.pool, jobId);
      const text = renderReport({ ...data, rules: { "S1|x": { found: 1, verifiedFixed: 0, deferred: 0 } } }, "  Two tasks need you.  ");
      assert.match(text, /\| S1\\\|x \| 1 \| 0 \| 0 \|/);
      assert.match(text, /## Summary \(written by a model from the facts above\)\nTwo tasks need you\.\n$/);
    });
  });

  describe("timeline and events.jsonl", () => {
    it("writes one line per event with UTC and IST, and omits empty details", async () => {
      const data = await collectReport(db.pool, jobId);
      const lines = renderTimeline(data.events, data.job).split("\n").filter((line) => line.startsWith("- "));
      assert.equal(lines.length, data.events.length);
      assert.equal(lines[0], "- 2026-12-20 17:29:00Z | 2026-12-20 22:59:00 IST | worker_start | worker-a");
      assert.ok(lines.some((line) => line.includes("| plan | control {\"tasks\":4}")));
      assert.ok(lines.some((line) => line.includes("| takeover | worker-b task ") && line.includes("ticket 70")));
    });

    it("renders an empty job and an empty event list", () => {
      assert.match(renderTimeline([], /** @type {any} */ ({ id: "3" })), /No events\./);
      assert.equal(renderEventsJsonl([]), "");
    });

    it("renders events.jsonl with ISO times", async () => {
      const data = await collectReport(db.pool, jobId);
      const lines = renderEventsJsonl(data.events).trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(lines.length, data.events.length);
      assert.equal(lines[0].at, "2026-12-20T17:29:00.000Z");
      assert.equal(lines[0].kind, "worker_start");
    });
  });

  describe("writeReport", () => {
    it("writes the three files into runs/<IST date>-job<id>, redacted", async () => {
      const result = await writeReport({ db: db.pool, jobId, runsDir, secrets: ["owner/async"] });
      assert.equal(path.basename(result.dir), `2026-12-20-job${jobId}`);
      assert.deepEqual((await readdir(result.dir)).sort(), ["events.jsonl", "report.md", "timeline.md"]);
      const report = await readFile(path.join(result.dir, "report.md"), "utf8");
      const timeline = await readFile(path.join(result.dir, "timeline.md"), "utf8");
      const events = await readFile(path.join(result.dir, "events.jsonl"), "utf8");
      assert.match(report, /Duplicate work after restarts: 1/);
      assert.equal(timeline.split("\n").filter((line) => line.startsWith("- ")).length, 15);
      assert.equal(events.trim().split("\n").length, 15);
      for (const text of [report, timeline, events]) {
        assert.ok(!text.includes(LEAKED_TOKEN));
      }
      assert.ok(!report.includes("Repository: owner/async"), "a secret value is masked wherever it appears");
      assert.ok(report.includes("[REDACTED]"));
    });

    it("masks a token that appears in a task error", async () => {
      const result = await writeReport({ db: db.pool, jobId, runsDir });
      const report = await readFile(path.join(result.dir, "report.md"), "utf8");
      assert.ok(report.includes("npm test failed with [REDACTED] in the output"));
    });

    it("runs again over the same files", async () => {
      const first = await writeReport({ db: db.pool, jobId, runsDir });
      const second = await writeReport({ db: db.pool, jobId, runsDir });
      assert.equal(first.dir, second.dir);
    });

    it("adds the model's summary below the facts, and gives the model only masked facts", async () => {
      /** @type {string[]} */
      const seen = [];
      const result = await writeReport({
        db: db.pool,
        jobId,
        runsDir,
        secrets: ["tests_failed"],
        summarize: async (facts) => {
          seen.push(facts);
          return "Quiet night, one task needs you.";
        }
      });
      const report = await readFile(path.join(result.dir, "report.md"), "utf8");
      assert.match(report, /## Summary[^\n]*\nQuiet night, one task needs you\.\n$/);
      assert.equal(seen.length, 1);
      assert.ok(!seen[0].includes("tests_failed"));
      assert.ok(seen[0].includes("Duplicate work after restarts: 1"));
    });

    it("still writes a complete report when the model fails or says nothing", async () => {
      /** @type {string[]} */
      const logs = [];
      for (const summarize of [
        async () => {
          throw new Error("model is down");
        },
        async () => null
      ]) {
        const result = await writeReport({ db: db.pool, jobId, runsDir, summarize, log: (message) => logs.push(message) });
        const report = await readFile(path.join(result.dir, "report.md"), "utf8");
        assert.match(report, /Duplicate work after restarts: 1/);
        assert.ok(!report.includes("## Summary"));
      }
      assert.ok(logs.includes("report summary skipped"));
    });

    it("shows the code change of each pull request, masked, and survives one it cannot read", async () => {
      const diff = `@@ -1 +1 @@\n-var a = "${LEAKED_TOKEN}"\n+let a = "${LEAKED_TOKEN}"`;
      const good = await writeReport({ db: db.pool, jobId, runsDir, fetchDiff: async () => diff });
      const text = await readFile(path.join(good.dir, "report.md"), "utf8");
      assert.ok(text.includes("+let a ="));
      assert.ok(!text.includes(LEAKED_TOKEN));
      const bad = await writeReport({ db: db.pool, jobId, runsDir, fetchDiff: async () => Promise.reject(new Error("offline")) });
      assert.match(await readFile(path.join(bad.dir, "report.md"), "utf8"), /code change could not be read/);
    });

    it("fails for a job that does not exist", async () => {
      await assert.rejects(writeReport({ db: db.pool, jobId: "999999", runsDir }), /not found/);
    });
  });
}

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
if (databaseUrl) {
  describe("control/reporter with a database", () => suite(databaseUrl));
} else {
  describe("control/reporter with a database", { skip: "DATABASE_URL is not set: reporter tests need a real PostgreSQL" }, () => {
    it("needs PostgreSQL", () => {
      assert.equal(databaseUrl, undefined);
    });
  });
}
