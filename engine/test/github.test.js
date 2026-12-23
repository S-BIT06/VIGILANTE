// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_BRANCH, createGithub, labelFor, MIN_PR_INTERVAL_MS, RepoRefusedError } from "../src/shared/github.js";

const FAKE_GH = fileURLToPath(new URL("./fixtures/fake-gh.js", import.meta.url));
const TOKEN = "fake-gh-token-for-tests";
const FORK = "bot/async";
const PR_URL = "https://github.com/bot/async/pull/12";

/** @type {string} */
let workDir;
/** @type {string} */
let binDir;
/** @type {string} */
let logFile;
let counter = 0;

before(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "gh-test-"));
  binDir = path.join(workDir, "bin");
  await mkdir(binDir);
  await symlink(FAKE_GH, path.join(binDir, "gh"));
});

after(async () => {
  await rm(workDir, { recursive: true, force: true });
});

beforeEach(async () => {
  logFile = path.join(workDir, `calls-${counter++}.jsonl`);
  await writeFile(logFile, "");
});

/**
 * Environment with the fake gh first on PATH.
 * @param {Record<string, string>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
function fakeEnv(extra = {}) {
  return { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, FAKE_GH_LOG: logFile, FAKE_GH_PR_URL: PR_URL, ...extra };
}

/** @returns {Promise<Array<{ argv: string[], token: string|null }>>} */
async function calls() {
  const text = await readFile(logFile, "utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * @param {Record<string, string>} [extra]
 * @param {Partial<Parameters<typeof createGithub>[0]>} [options]
 */
function client(extra = {}, options = {}) {
  return createGithub({ token: TOKEN, env: fakeEnv(extra), ...options });
}

const PR = { repo: FORK, head: "fix/task-7-t42", title: "Fix SonarQube issues in lib/map.js", body: "Body text", label: labelFor("7") };

describe("shared/github createDraftPr", () => {
  it("always passes --repo <fork> and --base main, as a draft with the label", async () => {
    const github = client();
    const pr = await github.createDraftPr(PR);
    assert.deepEqual(pr, { repo: FORK, number: 12, url: PR_URL, isDraft: true, headRefName: "fix/task-7-t42", createdAt: pr.createdAt });

    const all = await calls();
    const create = all.find((call) => call.argv[0] === "pr" && call.argv[1] === "create");
    assert.ok(create);
    const { argv } = create;
    assert.equal(argv[argv.indexOf("--repo") + 1], FORK);
    assert.equal(argv[argv.indexOf("--base") + 1], "main");
    assert.equal(argv[argv.indexOf("--head") + 1], "fix/task-7-t42");
    assert.equal(argv[argv.indexOf("--label") + 1], "vigilante-task-7");
    assert.ok(argv.includes("--draft"));
    for (const call of all.filter((c) => c.argv[0] === "pr" || c.argv[0] === "label")) {
      assert.equal(call.argv[call.argv.indexOf("--repo") + 1], FORK, call.argv.join(" "));
    }
    assert.equal(all[0].argv[2], FORK, "the fork check names the same repo");
  });

  it("creates the label first, and gives gh the token only as GH_TOKEN", async () => {
    await client().createDraftPr(PR);
    const all = await calls();
    const kinds = all.map((call) => `${call.argv[0]} ${call.argv[1]}`);
    assert.deepEqual(kinds, ["repo view", "api user", "label create", "pr create"]);
    assert.ok(all[2].argv.includes("--force"));
    assert.ok(all.every((call) => call.token === TOKEN));
    assert.ok(all.every((call) => !call.argv.join(" ").includes(TOKEN)));
  });

  it("refuses to run when the repo is not a fork", async () => {
    const github = client({ FAKE_GH_REPO_JSON: JSON.stringify({ isFork: false, parent: null, owner: { login: "caolan" } }) });
    await assert.rejects(github.createDraftPr({ ...PR, repo: "caolan/async" }), (error) => {
      assert.ok(error instanceof RepoRefusedError);
      assert.match(error.message, /not a fork/);
      return true;
    });
    const kinds = (await calls()).map((call) => call.argv[0]);
    assert.ok(!kinds.includes("pr") && !kinds.includes("label"), "nothing was written");
  });

  it("refuses a fork that another account owns", async () => {
    const github = client({ FAKE_GH_LOGIN: "someone-else" });
    await assert.rejects(github.createDraftPr(PR), /owned by bot, not by someone-else/);
    assert.ok(!(await calls()).some((call) => call.argv[0] === "pr"));
  });

  it("uses the configured owner instead of asking gh which account the token is", async () => {
    const github = client({ FAKE_GH_LOGIN: "someone-else" }, { owner: "BOT" });
    await github.createDraftPr(PR);
    assert.ok(!(await calls()).some((call) => call.argv[0] === "api"));
    await assert.rejects(client({}, { owner: "other" }).createDraftPr(PR), RepoRefusedError);
  });

  it("refuses when it cannot check the repo, and when the token's account is unknown", async () => {
    await assert.rejects(client({ FAKE_GH_FAIL: "repo view", FAKE_GH_FAIL_MESSAGE: "not found" }).createDraftPr(PR), /Cannot check bot\/async/);
    await assert.rejects(client({ FAKE_GH_LOGIN: "" }).createDraftPr(PR), /Cannot tell which account/);
  });

  it("refuses a base other than main and a repo that is not owner/name", async () => {
    const github = client();
    await assert.rejects(github.createDraftPr({ ...PR, base: "develop" }), /always target main/);
    await assert.rejects(github.createDraftPr({ ...PR, repo: "not-a-repo" }), /expected owner\/name/);
    await assert.rejects(github.createDraftPr({ ...PR, repo: "a/b c" }), RepoRefusedError);
    assert.equal(BASE_BRANCH, "main");
    assert.deepEqual(await calls(), []);
  });

  it("checks the fork once per client", async () => {
    const github = client();
    await github.findPrByLabel({ repo: FORK, label: "x" });
    await github.findPrByLabel({ repo: FORK, label: "x" });
    const views = (await calls()).filter((call) => call.argv[0] === "repo");
    assert.equal(views.length, 1);
  });

  it("fails when gh prints no pull request URL", async () => {
    await assert.rejects(client({ FAKE_GH_PR_URL: "created something" }).createDraftPr(PR), /did not print a pull request URL/);
  });

  it("masks the token in a gh failure", async () => {
    const github = client({ FAKE_GH_FAIL: "pr create", FAKE_GH_FAIL_MESSAGE: `HTTP 403 for ${TOKEN}` });
    await assert.rejects(github.createDraftPr(PR), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^gh pr create failed: HTTP 403 for \[REDACTED\]$/);
      return true;
    });
  });

  it("allows at most one PR per interval, waiting for the rest", async () => {
    let time = 1_000_000;
    /** @type {number[]} */
    const sleeps = [];
    const github = client({}, {
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      }
    });
    await github.createDraftPr(PR);
    time += 20_000;
    await github.createDraftPr({ ...PR, head: "fix/task-8-t43", label: labelFor("8") });
    assert.deepEqual(sleeps, [MIN_PR_INTERVAL_MS - 20_000]);
    time += MIN_PR_INTERVAL_MS;
    await github.createDraftPr({ ...PR, head: "fix/task-9-t44", label: labelFor("9") });
    assert.equal(sleeps.length, 1, "no wait once a full interval has passed");
  });
});

describe("shared/github PR lookup and changes", () => {
  const listed = JSON.stringify([
    { number: 3, url: "https://github.com/bot/async/pull/3", isDraft: false, headRefName: "fix/task-7-t10", createdAt: "2026-12-20T01:00:00Z" },
    { number: 9, url: "https://github.com/bot/async/pull/9", isDraft: true, headRefName: "fix/task-7-t12", createdAt: "2026-12-20T02:00:00Z" }
  ]);

  it("findPrByLabel returns null when no PR has the label", async () => {
    assert.equal(await client().findPrByLabel({ repo: FORK, label: "vigilante-task-7" }), null);
  });

  it("lists open PRs with the label, newest first, and asks only for that repo and label", async () => {
    const github = client({ FAKE_GH_PRS: listed });
    const prs = await github.listPrsByLabel({ repo: FORK, label: "vigilante-task-7" });
    assert.deepEqual(prs.map((pr) => pr.number), [9, 3]);
    assert.equal(prs[0].repo, FORK);
    assert.equal(prs[0].isDraft, true);
    assert.equal((await github.findPrByLabel({ repo: FORK, label: "vigilante-task-7" }))?.number, 9);
    const list = (await calls()).find((call) => call.argv[1] === "list");
    assert.ok(list);
    assert.equal(list.argv[list.argv.indexOf("--repo") + 1], FORK);
    assert.equal(list.argv[list.argv.indexOf("--label") + 1], "vigilante-task-7");
  });

  it("markReady and closePr name the repo and the PR number", async () => {
    const github = client();
    await github.markReady({ repo: FORK, number: 12 });
    await github.closePr({ repo: FORK, number: 3, comment: "duplicate" });
    const all = await calls();
    const ready = all.find((call) => call.argv[1] === "ready");
    const close = all.find((call) => call.argv[1] === "close");
    assert.deepEqual(ready?.argv, ["pr", "ready", "12", "--repo", FORK]);
    assert.deepEqual(close?.argv, ["pr", "close", "3", "--repo", FORK, "--comment", "duplicate"]);
  });

  it("markReady refuses a repo that is not our fork", async () => {
    const github = client({ FAKE_GH_REPO_JSON: JSON.stringify({ isFork: false, parent: null, owner: { login: "caolan" } }) });
    await assert.rejects(github.markReady({ repo: "caolan/async", number: 1 }), RepoRefusedError);
  });

  it("labelFor builds the label from the task id", () => {
    assert.equal(labelFor("42"), "vigilante-task-42");
  });

  it("runs the real gh program from PATH when no runner is given", async () => {
    const github = createGithub({ token: TOKEN, env: fakeEnv() });
    assert.equal(await github.findPrByLabel({ repo: FORK, label: "x" }), null);
  });

  it("accepts a replacement runner and passes it the arguments and the token", async () => {
    /** @type {Array<{ args: string[], token: string|undefined }>} */
    const seen = [];
    const github = createGithub({
      token: TOKEN,
      owner: "bot",
      run: async (args, env) => {
        seen.push({ args, token: env.GH_TOKEN });
        return args[0] === "repo" ? JSON.stringify({ isFork: true, parent: {}, owner: { login: "bot" } }) : "[]";
      }
    });
    assert.deepEqual(await github.listPrsByLabel({ repo: FORK, label: "l" }), []);
    assert.equal(seen[0].token, TOKEN);
    assert.deepEqual(seen[0].args.slice(0, 2), ["repo", "view"]);
  });
});

describe("shared/github read-only repo calls", () => {
  it("reads a repo endpoint with gh api and parses it", async () => {
    const info = await client({ FAKE_GH_REPO_API: '{"permissions":{"push":false}}' }).getRepoJson(FORK);
    assert.deepEqual(info, { permissions: { push: false } });
    assert.deepEqual((await calls())[0].argv, ["api", `repos/${FORK}`]);
    assert.equal((await calls())[0].token, TOKEN);
  });

  it("reads sub-resources and reports a missing file with gh's own text", async () => {
    const github = client({ FAKE_GH_NO_WORKFLOW: "1" });
    assert.deepEqual(await client().getRepoJson(FORK, "/actions/permissions"), { enabled: true, allowed_actions: "all" });
    await assert.rejects(github.getRepoJson(FORK, "/contents/.github/workflows/sonar.yml?ref=main"), /404/);
  });

  it("refuses a bad repo or a suffix that is not a path under the repo", async () => {
    await assert.rejects(client().getRepoJson("not a repo"), RepoRefusedError);
    for (const suffix of ["/../../user", "actions", "/a b", "/x;y"]) {
      await assert.rejects(client().getRepoJson(FORK, suffix), RepoRefusedError, suffix);
    }
  });

  it("exposes the fork check", async () => {
    await client().assertOurFork(FORK);
    await assert.rejects(client({ FAKE_GH_LOGIN: "other" }).assertOurFork(FORK), RepoRefusedError);
  });
});
