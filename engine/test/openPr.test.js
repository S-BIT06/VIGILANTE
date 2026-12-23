// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runGit } from "../src/worker/git.js";
import {
  createOpenPrDeps,
  DEFAULT_BODY_TEMPLATE_PATH,
  openOrReusePr,
  parseNumstat,
  pickPrToKeep,
  renderPrBody,
  ticketOfBranch
} from "../src/worker/openPr.js";

const FORK = "bot/async";
const TASK = { id: "7", job_id: "3", ticket: "42", file: "lib/map.js" };
const ISSUES = [
  { issue_key: "AZm6rIh1g-C5Z_YC3ur0", rule: "javascript:S3504", rule_name: "var declarations", line: 10 },
  { issue_key: "second key", rule: "javascript:S3504", rule_name: "var declarations", line: 40 }
];
const BRANCH = "fix/task-7-t42";
const COMMIT = "c".repeat(40);

/**
 * @param {number} number
 * @param {string} branch
 * @param {boolean} [isDraft]
 * @returns {import("../src/shared/github.js").PullRequest}
 */
function pr(number, branch, isDraft = false) {
  return { repo: FORK, number, url: `https://github.com/${FORK}/pull/${number}`, isDraft, headRefName: branch, createdAt: "2026-12-20T00:00:00Z" };
}

/**
 * Deps with an in-memory GitHub. `existing` are the open PRs with the task's label.
 * @param {{ existing?: import("../src/shared/github.js").PullRequest[], fenced?: boolean }} [options]
 */
function makeDeps({ existing = [], fenced = false } = {}) {
  /** @type {any[]} */
  const created = [];
  /** @type {number[]} */
  const readied = [];
  /** @type {any[]} */
  const closed = [];
  /** @type {any[]} */
  const updates = [];
  /** @type {any[]} */
  const events = [];
  /** @type {import("../src/worker/openPr.js").OpenPrDeps} */
  const deps = {
    repo: FORK,
    sonarHostUrl: "https://sonarcloud.io/",
    projectKey: "bot_async",
    workerId: "worker-a",
    github: {
      listPrsByLabel: async () => existing,
      createDraftPr: async (args) => {
        created.push(args);
        return pr(50, args.head, true);
      },
      markReady: async (target) => {
        readied.push(target.number);
      },
      closePr: async (args) => {
        closed.push(args);
      }
    },
    diffStat: async () => ({ added: 3, deleted: 2 }),
    fencedUpdate: async (args) => {
      updates.push(args);
      return !fenced;
    },
    recordEvent: async (kind, detail) => {
      events.push({ kind, detail });
    },
    readTemplate: () => readFile(DEFAULT_BODY_TEMPLATE_PATH, "utf8")
  };
  return { deps, created, readied, closed, updates, events };
}

/** @param {ReturnType<typeof makeDeps>} made */
function open(made) {
  return openOrReusePr({ task: TASK, issues: ISSUES, branch: BRANCH, commit: COMMIT, attempt: 2, deps: made.deps });
}

describe("worker/openPr openOrReusePr", () => {
  it("creates one draft PR on main with the task label, marks it ready and records it on the task", async () => {
    const made = makeDeps();
    const result = await open(made);
    assert.deepEqual(result, { result: "opened", pr: { number: 50, url: `https://github.com/${FORK}/pull/50` }, closed: [] });

    assert.equal(made.created.length, 1);
    const [args] = made.created;
    assert.equal(args.repo, FORK);
    assert.equal(args.base, "main");
    assert.equal(args.head, BRANCH);
    assert.equal(args.label, "vigilante-task-7");
    assert.equal(args.title, "Fix SonarQube issues in lib/map.js");
    assert.deepEqual(made.readied, [50]);
    assert.deepEqual(made.updates, [
      { taskId: "7", ticket: "42", fields: { pr_url: `https://github.com/${FORK}/pull/50`, step: "pr_open", status: "done" } }
    ]);
  });

  it("fills the PR body from the template, with a SonarQube link for each issue", async () => {
    const made = makeDeps();
    await open(made);
    const { body } = made.created[0];
    assert.match(body, /^## Fixes SonarQube issues in `lib\/map\.js`\n/);
    assert.match(body, /- javascript:S3504 var declarations \(line 10\) — https:\/\/sonarcloud\.io\/project\/issues\?id=bot_async&open=AZm6rIh1g-C5Z_YC3ur0\n/);
    assert.match(body, /open=second%20key/);
    assert.match(body, /\*\*What changed:\*\* lib\/map\.js: \+3 −2 lines/);
    assert.match(body, /5 lines changed/);
    assert.match(body, /Attempts: 2 · Worker: worker-a · Ticket: #42/);
    assert.match(body, /Needs a human review before merge\.\n$/);
    assert.doesNotMatch(body, /\{\w+\}/);
  });

  it("reuses the PR that already has the label: no second PR (after a takeover)", async () => {
    const made = makeDeps({ existing: [pr(30, "fix/task-7-t10")] });
    const result = await open(made);
    assert.deepEqual(result, { result: "reused", pr: { number: 30, url: `https://github.com/${FORK}/pull/30` }, closed: [] });
    assert.equal(made.created.length, 0);
    assert.deepEqual(made.readied, []);
    assert.equal(made.updates.length, 1);
    assert.equal(made.updates[0].fields.pr_url, `https://github.com/${FORK}/pull/30`);
  });

  it("marks an existing draft PR ready (the worker died between create and ready)", async () => {
    const made = makeDeps({ existing: [pr(31, "fix/task-7-t10", true)] });
    await open(made);
    assert.deepEqual(made.readied, [31]);
  });

  it("keeps the PR of the newest ticket when two exist, closes the other with a comment, and records duplicate_pr", async () => {
    const made = makeDeps({ existing: [pr(9, "fix/task-7-t12"), pr(30, "fix/task-7-t10")] });
    const result = await open(made);
    assert.deepEqual(result, { result: "reused", pr: { number: 9, url: `https://github.com/${FORK}/pull/9` }, closed: [30] });
    assert.equal(made.created.length, 0);
    assert.equal(made.closed.length, 1);
    assert.equal(made.closed[0].repo, FORK);
    assert.equal(made.closed[0].number, 30);
    assert.match(made.closed[0].comment, /duplicate of #9/);
    assert.deepEqual(made.events, [{ kind: "duplicate_pr", detail: { kept: 9, closed: [30] } }]);
    assert.equal(made.updates[0].fields.pr_url, `https://github.com/${FORK}/pull/9`);
  });

  it("keeps the newest ticket's PR even when an older ticket's PR has a higher number", async () => {
    const made = makeDeps({ existing: [pr(40, "fix/task-7-t10"), pr(20, "fix/task-7-t12")] });
    const result = await open(made);
    assert.ok(result.result === "reused");
    assert.equal(result.pr.number, 20);
    assert.deepEqual(result.closed, [40]);
  });

  it("reports a fenced task and still leaves the single PR in place", async () => {
    const made = makeDeps({ fenced: true });
    assert.deepEqual(await open(made), { result: "fenced" });
    assert.equal(made.created.length, 1);
  });
});

describe("worker/openPr helpers", () => {
  it("ticketOfBranch reads the ticket from the branch name, and -1 when there is none", () => {
    assert.equal(ticketOfBranch("fix/task-7-t42"), 42);
    assert.equal(ticketOfBranch("feature/other"), -1);
  });

  it("pickPrToKeep prefers the higher ticket, then the higher PR number", () => {
    assert.equal(pickPrToKeep([pr(1, "fix/task-7-t5"), pr(2, "fix/task-7-t9")]).number, 2);
    assert.equal(pickPrToKeep([pr(5, "fix/task-7-t5"), pr(2, "fix/task-7-t9")]).number, 2);
    assert.equal(pickPrToKeep([pr(3, "fix/task-7-t5"), pr(8, "fix/task-7-t5")]).number, 8);
    assert.equal(pickPrToKeep([pr(8, "fix/task-7-t5"), pr(3, "fix/task-7-t5")]).number, 8);
    assert.equal(pickPrToKeep([pr(4, "odd-name")]).number, 4);
  });

  it("parseNumstat adds up lines and counts a binary file as 0", () => {
    assert.deepEqual(parseNumstat("3\t2\tlib/map.js\n-\t-\timg.png\n"), { added: 3, deleted: 2 });
    assert.deepEqual(parseNumstat(""), { added: 0, deleted: 0 });
  });

  it("renderPrBody never expands a placeholder inside a value", () => {
    const made = makeDeps();
    const body = renderPrBody({
      template: "{file} / {issues}",
      deps: made.deps,
      task: { ...TASK, file: "{issues}" },
      issues: [],
      attempt: 1,
      stat: { added: 0, deleted: 0 }
    });
    assert.equal(body, "{issues} / ");
  });

  it("renderPrBody links issues quickly even when the host URL ends in a very long run of slashes", () => {
    const made = makeDeps();
    const deps = { ...made.deps, sonarHostUrl: `https://sonarcloud.io${"/".repeat(50_000)}` };
    const started = Date.now();
    const body = renderPrBody({ template: "{issues}", deps, task: TASK, issues: ISSUES.slice(0, 1), attempt: 1, stat: { added: 0, deleted: 0 } });
    assert.ok(Date.now() - started < 1000);
    assert.ok(body.includes("https://sonarcloud.io/project/issues?id="));
  });

  it("pickPrToKeep does not throw on a single PR", () => {
    assert.equal(pickPrToKeep([pr(9, "x")]).number, 9);
  });
});

describe("worker/openPr createOpenPrDeps", () => {
  it("reads the real diff against origin/main for one file, and wires the database", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "openpr-"));
    try {
      const identity = ["-c", "user.name=t", "-c", "user.email=t@example.test"];
      await runGit(["init", "-b", "main"], { cwd: dir });
      await mkdir(path.join(dir, "lib"));
      await writeFile(path.join(dir, "lib", "map.js"), "var a = 1;\nvar b = 2;\n");
      await runGit(["add", "."], { cwd: dir });
      await runGit([...identity, "commit", "-m", "base"], { cwd: dir });
      await runGit(["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: dir });
      await writeFile(path.join(dir, "lib", "map.js"), "let a = 1;\nvar b = 2;\n");
      await runGit([...identity, "commit", "-am", "fix"], { cwd: dir });
      const commit = (await runGit(["rev-parse", "HEAD"], { cwd: dir })).trim();

      /** @type {any[]} */
      const queries = [];
      const pool = {
        query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
          queries.push({ text, values });
          return { rows: [], rowCount: 1 };
        }
      };
      const config = /** @type {any} */ ({
        workerId: "w1",
        targetRepoDir: dir,
        sonar: { hostUrl: "https://sonarcloud.io", targetProjectKey: "bot_async" },
        github: { token: "tok", targetRepo: FORK, owner: "bot" }
      });
      const deps = createOpenPrDeps({ config, pool, task: { id: "7", job_id: "3" }, ticket: "42" });
      assert.equal(deps.repo, FORK);
      assert.deepEqual(await deps.diffStat({ commit, file: "lib/map.js" }), { added: 1, deleted: 1 });
      assert.match(await deps.readTemplate(), /Fixes SonarQube issues/);
      await deps.recordEvent("duplicate_pr", { kept: 1 });
      assert.equal(await deps.fencedUpdate({ taskId: "7", ticket: "42", fields: { step: "pr_open" } }), true);
      assert.deepEqual(queries[0].values.slice(0, 5), ["3", "7", "w1", "42", "duplicate_pr"]);
      assert.match(queries[1].text, /UPDATE tasks/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
