// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { createPool } from "../src/shared/db.js";
import { migrate } from "../src/shared/migrate.js";
import { createSonarClient } from "../src/shared/sonar.js";
import {
  buildTaskInputs,
  classifyIssues,
  componentPath,
  exclusionsFrom,
  plan,
  rankFiles
} from "../src/control/planner.js";
import { loadRules } from "../src/control/rules.js";
import { buildScenario, createScenarioFetch, createTargetRepo } from "./support/fakeSonar.js";

/** @type {import("../src/control/safety.js").Rules} */
const RULES = { allow: ["S3504"], deny: ["S3776"], needsHuman: {} };

/**
 * @param {string} key
 * @param {Partial<import("../src/shared/sonar.js").SonarIssue>} [extra]
 * @returns {import("../src/shared/sonar.js").SonarIssue}
 */
function issue(key, extra = {}) {
  return {
    key,
    rule: "javascript:S3504",
    component: "proj:lib/a.js",
    line: 1,
    message: "Replace this var with let or const.",
    impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }],
    ...extra
  };
}

describe("control/planner pure logic", () => {
  it("strips the project key from a component", () => {
    assert.equal(componentPath("proj:lib/a.js", "proj"), "lib/a.js");
    assert.equal(componentPath("other:lib/a.js", "proj"), "other:lib/a.js");
  });

  it("reads exclusions from the job answers and tolerates missing or odd answers", () => {
    const parsed = exclusionsFrom({ excludedFiles: ["lib/a.js"], excludedRules: ["S1"] });
    assert.ok(parsed.files.has("lib/a.js"));
    assert.ok(parsed.rules.has("S1"));
    for (const answers of [{}, null, undefined, { excludedFiles: "lib/a.js", excludedRules: 3 }]) {
      const empty = exclusionsFrom(answers);
      assert.equal(empty.files.size, 0);
      assert.equal(empty.rules.size, 0);
    }
  });

  it("separates safe issues and counts the unsafe ones by reason", () => {
    const issues = [
      issue("ok"),
      issue("denied", { rule: "javascript:S3776" }),
      issue("denied-2", { rule: "javascript:S3776" }),
      issue("untested", { component: "proj:tools/x.js" }),
      issue("file-excluded", { component: "proj:lib/skip.js" }),
      issue("rule-excluded", { rule: "S3504", component: "proj:lib/b.js" })
    ];
    const result = classifyIssues(issues, {
      rules: RULES,
      projectKey: "proj",
      filesWithTests: new Set(["lib/a.js", "lib/skip.js", "lib/b.js"]),
      exclusions: { files: new Set(["lib/skip.js"]), rules: new Set() }
    });
    assert.deepEqual(result.safe.map((c) => [c.file, c.issue.key]), [
      ["lib/a.js", "ok"],
      ["lib/b.js", "rule-excluded"]
    ]);
    assert.deepEqual(result.unsafeByReason, { rule_denied: 2, no_tests: 1, excluded: 1 });
  });

  it("treats an excluded rule as unsafe, with or without the prefix", () => {
    const result = classifyIssues([issue("a")], {
      rules: RULES,
      projectKey: "proj",
      filesWithTests: new Set(["lib/a.js"]),
      exclusions: { files: new Set(), rules: new Set(["S3504"]) }
    });
    assert.deepEqual(result.unsafeByReason, { excluded: 1 });
  });

  it("ranks files by issue count, then path, and orders issues by line then key", () => {
    const at = (file, key, line) => ({ file, issue: issue(key, { line }) });
    const ranked = rankFiles([
      at("lib/b.js", "b1", 1),
      at("lib/a.js", "a1", 1),
      at("lib/c.js", "c3", 30),
      at("lib/c.js", "c2", 20),
      at("lib/c.js", "c1b", 10),
      at("lib/c.js", "c1a", 10)
    ]);
    assert.deepEqual(ranked.map((r) => r.file), ["lib/c.js", "lib/a.js", "lib/b.js"]);
    assert.deepEqual(ranked[0].issues.map((i) => i.key), ["c1a", "c1b", "c2", "c3"]);
  });

  it("gives a stable order for file-level issues without a line", () => {
    const noLine = { file: "lib/a.js", issue: issue("x", { line: undefined }) };
    const withLine = { file: "lib/a.js", issue: issue("y", { line: 3 }) };
    assert.deepEqual(rankFiles([withLine, noLine])[0].issues.map((i) => i.key), ["x", "y"]);
  });

  it("returns no files for no candidates", () => {
    assert.deepEqual(rankFiles([]), []);
  });

  it("puts the first N issues in the task and defers the rest", () => {
    const issues = [1, 2, 3, 4, 5, 6, 7].map((n) => issue(`k${n}`, { line: n }));
    const inputs = buildTaskInputs([{ file: "lib/a.js", issues }], new Map([["S3504", "Use let"]]), 5);
    assert.equal(inputs.length, 1);
    assert.deepEqual(inputs[0].issues.map((i) => i.issueKey), ["k1", "k2", "k3", "k4", "k5"]);
    assert.deepEqual(inputs[0].deferredIssues?.map((i) => i.issueKey), ["k6", "k7"]);
    assert.deepEqual(inputs[0].issues[0], {
      issueKey: "k1",
      rule: "S3504",
      ruleName: "Use let",
      message: "Replace this var with let or const.",
      file: "lib/a.js",
      line: 1
    });
  });

  it("falls back to the rule key for an unknown rule name and to line 0 for file-level issues", () => {
    const issues = [issue("k1", { line: undefined })];
    const [task] = buildTaskInputs([{ file: "lib/a.js", issues }], new Map(), 5);
    assert.equal(task.issues[0].ruleName, "S3504");
    assert.equal(task.issues[0].line, 0);
    assert.deepEqual(task.deferredIssues, []);
  });
});

describe("control/planner plan guards", () => {
  it("refuses to plan a stopped or finished job", async () => {
    for (const status of /** @type {const} */ (["stopped", "finished"])) {
      const job = /** @type {any} */ ({ id: "1", status, answers: {} });
      await assert.rejects(
        plan({ db: /** @type {any} */ (null), sonar: /** @type {any} */ (null), job, rules: RULES, repoDir: ".", projectKey: "p" }),
        /nothing to plan/
      );
    }
  });

  it("fails clearly when the target checkout is missing", async () => {
    const job = /** @type {any} */ ({ id: "1", status: "running", answers: {} });
    await assert.rejects(
      plan({
        db: /** @type {any} */ (null),
        sonar: /** @type {any} */ (null),
        job,
        rules: RULES,
        repoDir: path.join(tmpdir(), "definitely-not-here-4821"),
        projectKey: "p"
      }),
      /Target repo checkout not found/
    );
  });
});

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: planner database tests need a real PostgreSQL";

describe("control/planner plan end to end", { skip }, () => {
  /** @type {import("pg").Pool} */
  let pool;
  /** @type {string} */
  let repoDir;
  /** @type {string[]} */
  const jobIds = [];
  /** @type {Awaited<ReturnType<typeof buildScenario>>} */
  let scenario;

  before(async () => {
    pool = createPool(/** @type {string} */ (databaseUrl));
    await migrate(pool);
    repoDir = await mkdtemp(path.join(tmpdir(), "planner-repo-"));
    await createTargetRepo(repoDir);
    scenario = await buildScenario();
  });

  after(async () => {
    if (jobIds.length > 0) {
      await pool.query("DELETE FROM events WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM task_issues WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM tasks WHERE job_id = ANY($1::bigint[])", [jobIds]);
      await pool.query("DELETE FROM jobs WHERE id = ANY($1::bigint[])", [jobIds]);
    }
    await pool.end();
    await rm(repoDir, { recursive: true, force: true });
  });

  /**
   * @param {Record<string, unknown>} [answers]
   * @returns {Promise<import("../src/shared/db.js").JobRow>}
   */
  async function createJob(answers = { excludedFiles: ["lib/excluded.js"] }) {
    const { rows } = await pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status, answers)
       VALUES ('owner/async', now(), now() + interval '8 hours', 10, 'running', $1::jsonb) RETURNING *`,
      [JSON.stringify(answers)]
    );
    jobIds.push(rows[0].id);
    return rows[0];
  }

  /**
   * @param {Pick<import("../src/shared/db.js").JobRow, "id"|"status"|"answers">} job
   * @param {{ scenario?: typeof scenario, dryRun?: boolean }} [options]
   */
  async function runPlan(job, { scenario: used = scenario, dryRun = false } = {}) {
    const { fetch, calls } = createScenarioFetch(used);
    const sonar = createSonarClient({ hostUrl: "https://sonar.example.test", token: "fake-test-token-not-a-secret", fetch });
    const result = await plan({
      db: pool,
      sonar,
      job,
      rules: await loadRules(),
      repoDir,
      projectKey: used.projectKey,
      dryRun
    });
    return { result, calls };
  }

  /** @param {string} jobId */
  async function readRows(jobId) {
    const tasks = (await pool.query("SELECT * FROM tasks WHERE job_id = $1 ORDER BY id", [jobId])).rows;
    const issues = (
      await pool.query("SELECT * FROM task_issues WHERE job_id = $1 ORDER BY file, line, issue_key", [jobId])
    ).rows;
    const events = (await pool.query("SELECT * FROM events WHERE job_id = $1 ORDER BY id", [jobId])).rows;
    return { tasks, issues, events };
  }

  it("writes ranked tasks, deferred issues and a plan event from the recorded responses", async () => {
    const job = await createJob();
    const { result, calls } = await runPlan(job);

    assert.deepEqual(result.counts, {
      found: 23,
      safe: 10,
      tasks: 3,
      deferred: 2,
      alreadyPlanned: 0,
      appended: 0,
      unsafeByReason: {
        rule_not_allowed: 7,
        rule_denied: 1,
        excluded: 1,
        impact_severity: 1,
        impact_quality: 1,
        no_tests: 1,
        unsafe_rule: 1
      }
    });
    assert.ok(calls.length > 1, "issues were read page by page");
    const search = calls.find((call) => call.url.pathname === "/api/issues/search");
    assert.equal(search?.url.searchParams.get("impactSoftwareQualities"), "MAINTAINABILITY");
    assert.equal(search?.url.searchParams.get("impactSeverities"), "LOW,MEDIUM");

    const { tasks, issues, events } = await readRows(job.id);
    assert.deepEqual(tasks.map((t) => [t.file, t.status]), [
      ["lib/each.js", "queued"],
      ["lib/internal/wrap.js", "queued"],
      ["lib/map.js", "queued"]
    ]);

    const each = issues.filter((i) => i.file === "lib/each.js");
    assert.equal(each.length, 7);
    assert.deepEqual(each.filter((i) => !i.deferred).map((i) => i.line), [10, 20, 30, 40, 50]);
    assert.ok(each.filter((i) => !i.deferred).every((i) => i.task_id === tasks[0].id));
    assert.deepEqual(each.filter((i) => i.deferred).map((i) => [i.line, i.task_id]), [[60, null], [70, null]]);
    assert.equal(issues.length, 10);
    assert.ok(issues.every((i) => i.rule === "S3504" && i.rule_name.includes("let")));
    assert.ok(issues.every((i) => i.verified_fixed === false));

    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "plan");
    assert.equal(events[0].detail.found, 23);
    assert.equal(events[0].detail.tasks, 3);
    assert.equal(events[0].detail.deferred, 2);
    assert.equal(events[0].detail.unsafeByReason.rule_denied, 1);
  });

  it("adds no tasks or issues when run a second time", async () => {
    const job = await createJob();
    await runPlan(job);
    const before = await readRows(job.id);

    const { result } = await runPlan(job);

    assert.equal(result.counts.tasks, 0);
    assert.equal(result.counts.deferred, 0);
    assert.equal(result.counts.alreadyPlanned, 3);
    assert.deepEqual(result.inserted.tasks, { inserted: 0, known: 0 });
    const after = await readRows(job.id);
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.issues, before.issues);
    assert.equal(after.events.length, 2, "each run records its own plan event");
    assert.equal(after.events[1].detail.tasks, 0);
  });

  it("applies the job's exclusions and plans separate jobs independently", async () => {
    const noExclusions = await createJob({});
    const { result } = await runPlan(noExclusions);
    assert.equal(result.counts.safe, 11);
    assert.equal(result.counts.tasks, 4);
    assert.equal(result.counts.unsafeByReason.excluded, undefined);

    const excludedRule = await createJob({ excludedRules: ["S3504"] });
    const second = await runPlan(excludedRule);
    assert.equal(second.result.counts.safe, 0);
    assert.equal(second.result.counts.tasks, 0);
    assert.equal(second.result.counts.unsafeByReason.excluded, 11);
    assert.equal((await readRows(excludedRule.id)).tasks.length, 0);
  });

  /**
   * @param {string[]} eachKeys Keys of the lib/each.js issues SonarQube still reports.
   * @returns {typeof scenario}
   */
  function scenarioWithEach(eachKeys) {
    const issues = scenario.issues.filter((i) => !i.key.startsWith("each-") || eachKeys.includes(i.key));
    return { ...scenario, issues };
  }

  it("appends new issues of a queued task up to the limit and defers the rest", async () => {
    const job = await createJob({});
    await runPlan(job, { scenario: scenarioWithEach(["each-10", "each-20", "each-30"]) });
    const first = await readRows(job.id);
    assert.equal(first.issues.filter((i) => i.file === "lib/each.js" && !i.deferred).length, 3);

    const { result } = await runPlan(job);

    assert.equal(result.counts.tasks, 0);
    assert.equal(result.counts.appended, 2);
    assert.equal(result.counts.deferred, 2);
    const { tasks, issues } = await readRows(job.id);
    const eachTask = tasks.find((t) => t.file === "lib/each.js");
    const each = issues.filter((i) => i.file === "lib/each.js");
    assert.deepEqual(each.filter((i) => !i.deferred).map((i) => i.line), [10, 20, 30, 40, 50]);
    assert.ok(each.filter((i) => !i.deferred).every((i) => i.task_id === eachTask.id));
    assert.deepEqual(each.filter((i) => i.deferred).map((i) => [i.line, i.task_id]), [[60, null], [70, null]]);

    const again = await runPlan(job);
    assert.equal(again.result.counts.appended, 0);
    assert.equal(again.result.counts.deferred, 0);
    assert.equal((await readRows(job.id)).issues.length, issues.length);
  });

  it("appends to a running task too, and gives a task whose work ended nothing new", async () => {
    const job = await createJob({});
    await runPlan(job, { scenario: scenarioWithEach(["each-10"]) });
    await pool.query("UPDATE tasks SET status = 'running' WHERE job_id = $1 AND file = 'lib/each.js'", [job.id]);
    await runPlan(job, { scenario: scenarioWithEach(["each-10", "each-20"]) });
    assert.equal((await readRows(job.id)).issues.filter((i) => i.file === "lib/each.js" && !i.deferred).length, 2);

    for (const status of ["done", "needs_human", "skipped"]) {
      await pool.query("UPDATE tasks SET status = $2 WHERE job_id = $1 AND file = 'lib/each.js'", [job.id, status]);
      const before = (await readRows(job.id)).issues.length;
      const { result } = await runPlan(job);
      assert.equal(result.counts.appended, 0, status);
      assert.equal(result.counts.tasks, 0, status);
      const after = await readRows(job.id);
      assert.equal(after.issues.length, before, status);
      assert.equal(after.tasks.filter((t) => t.file === "lib/each.js").length, 1, status);
    }
  });

  it("counts what it would plan on a dry run and writes nothing, even for a job that does not exist yet", async () => {
    const { result } = await runPlan({ id: "", status: "submitted", answers: { excludedFiles: ["lib/excluded.js"] } }, { dryRun: true });
    assert.equal(result.counts.tasks, 3);
    assert.equal(result.counts.deferred, 2);
    assert.deepEqual(result.inserted.tasks, { inserted: 0, known: 0 });

    const job = await createJob();
    await runPlan(job, { dryRun: true });
    const rows = await readRows(job.id);
    assert.deepEqual([rows.tasks.length, rows.issues.length, rows.events.length], [0, 0, 0]);
  });
});
