// @ts-check
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redact } from "./redact.js";

/**
 * GitHub through the `gh` CLI (docs/ARCHITECTURE.md section 10). The token reaches gh only as the
 * GH_TOKEN environment variable, never in an argument. Every call that writes names the repo
 * with --repo, and a repo is used only after it proved to be a fork owned by our own account, so
 * a wrong GITHUB_REPO can never make a worker open a PR on the upstream project.
 */

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 8 * 1024 * 1024;
const REPO_FORMAT = /^[\w.-]+\/[\w.-]+$/;
const PR_FIELDS = "number,url,isDraft,headRefName,createdAt";
const PR_URL = /\/pull\/(\d+)\s*$/;
const SUFFIX_FORMAT = /^\/[\w./?=&-]*$/;

export const BASE_BRANCH = "main";
export const MIN_PR_INTERVAL_MS = 60_000;
export const LABEL_PREFIX = "sharik-task-";
const LABEL_COLOR = "0E8A16";
const LABEL_DESCRIPTION = "Opened by SHARIK-LAYLA for one task";

/**
 * @typedef {Object} PullRequest
 * @property {string} repo "owner/name".
 * @property {number} number
 * @property {string} url
 * @property {boolean} isDraft
 * @property {string} headRefName
 * @property {string} createdAt
 */

/**
 * @typedef {(args: string[], env: NodeJS.ProcessEnv) => Promise<string>} GhRunner
 * Runs gh with these arguments and environment and returns stdout. Throws on a non-zero exit.
 */

/**
 * @typedef {Object} GithubOptions
 * @property {string} token Fine-grained token for the fork. Goes to gh as GH_TOKEN.
 * @property {string} [owner] Login that must own the fork. Empty: the token's own account.
 * @property {NodeJS.ProcessEnv} [env] Environment gh inherits. Defaults to process.env.
 * @property {string} [command] The gh program. Defaults to "gh" from PATH.
 * @property {GhRunner} [run] Replaces the real process, for tests.
 * @property {() => number} [now] Milliseconds, for the PR rate limit.
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {number} [minPrIntervalMs] Least time between two PRs of this client.
 */

/** Raised when a repo is not one the bot may write to. Nothing was sent to GitHub. */
export class RepoRefusedError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "RepoRefusedError";
  }
}

/**
 * @param {string} taskId
 * @returns {string} The PR label of a task, for example "sharik-task-7".
 */
export function labelFor(taskId) {
  return `${LABEL_PREFIX}${taskId}`;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} repo
 */
function assertRepoFormat(repo) {
  if (typeof repo !== "string" || !REPO_FORMAT.test(repo)) {
    throw new RepoRefusedError(`Refusing repo "${repo}": expected owner/name`);
  }
}

/**
 * @param {any} raw One entry of `gh pr list --json`.
 * @param {string} repo
 * @returns {PullRequest}
 */
function toPullRequest(raw, repo) {
  return {
    repo,
    number: Number(raw.number),
    url: String(raw.url),
    isDraft: Boolean(raw.isDraft),
    headRefName: String(raw.headRefName ?? ""),
    createdAt: String(raw.createdAt ?? "")
  };
}

/**
 * @param {GithubOptions} options
 */
export function createGithub({
  token,
  owner = "",
  env = process.env,
  command = "gh",
  run,
  now = Date.now,
  sleep = realSleep,
  minPrIntervalMs = MIN_PR_INTERVAL_MS
}) {
  /** @type {GhRunner} */
  const exec =
    run ??
    (async (args, childEnv) => {
      const { stdout } = await execFileAsync(command, args, { env: childEnv, maxBuffer: MAX_BUFFER });
      return stdout;
    });
  const ghEnv = { ...env, GH_TOKEN: token, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
  /** @type {Set<string>} */
  const verifiedRepos = new Set();
  /** @type {string|null} */
  let ownerLogin = owner || null;
  let lastCreatedAt = -Infinity;

  /**
   * Runs gh. A failure carries gh's own text with the token masked.
   * @param {string[]} args
   * @returns {Promise<string>}
   */
  async function gh(args) {
    try {
      return await exec(args, ghEnv);
    } catch (error) {
      const failure = /** @type {{ stderr?: string, message?: string }} */ (error);
      const detail = (failure.stderr || failure.message || "unknown error").trim();
      throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${redact(detail, [token])}`);
    }
  }

  /** @returns {Promise<string>} */
  async function ourLogin() {
    if (ownerLogin) return ownerLogin;
    const login = (await gh(["api", "user", "--jq", ".login"])).trim();
    if (!login) throw new RepoRefusedError("Cannot tell which account the token belongs to");
    ownerLogin = login;
    return login;
  }

  /**
   * Refuses any repo that is not a fork owned by our account. The answer is remembered.
   * @param {string} repo
   * @returns {Promise<void>}
   */
  async function assertOurFork(repo) {
    assertRepoFormat(repo);
    if (verifiedRepos.has(repo)) return;
    /** @type {{ isFork?: boolean, parent?: unknown, owner?: { login?: string } }} */
    let info;
    try {
      info = JSON.parse(await gh(["repo", "view", repo, "--json", "isFork,parent,owner"]));
    } catch (error) {
      throw new RepoRefusedError(`Cannot check ${repo}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!info.isFork || !info.parent) {
      throw new RepoRefusedError(`Refusing ${repo}: it is not a fork`);
    }
    const login = await ourLogin();
    if (String(info.owner?.login ?? "").toLowerCase() !== login.toLowerCase()) {
      throw new RepoRefusedError(`Refusing ${repo}: the fork is owned by ${info.owner?.login ?? "nobody"}, not by ${login}`);
    }
    verifiedRepos.add(repo);
  }

  /**
   * Waits until the per-worker limit of one PR per interval allows another.
   * @returns {Promise<void>}
   */
  async function waitForPrSlot() {
    const wait = lastCreatedAt + minPrIntervalMs - now();
    if (wait > 0) await sleep(wait);
    lastCreatedAt = now();
  }

  /**
   * @param {{ repo: string, label: string }} args
   * @returns {Promise<PullRequest[]>} Open PRs with this label, newest first.
   */
  async function listPrsByLabel({ repo, label }) {
    await assertOurFork(repo);
    const out = await gh(["pr", "list", "--repo", repo, "--label", label, "--state", "open", "--json", PR_FIELDS, "--limit", "20"]);
    const rows = /** @type {any[]} */ (JSON.parse(out || "[]"));
    return rows.map((row) => toPullRequest(row, repo)).sort((a, b) => b.number - a.number);
  }

  /**
   * @param {{ repo: string, label: string }} args
   * @returns {Promise<PullRequest|null>} The newest open PR with the label, or null.
   */
  async function findPrByLabel(args) {
    return (await listPrsByLabel(args))[0] ?? null;
  }

  /**
   * Opens a draft PR on the fork against main, creating the label first when it is missing.
   * @param {{ repo: string, base?: string, head: string, title: string, body: string, label: string }} args
   * @returns {Promise<PullRequest>}
   */
  async function createDraftPr({ repo, base = BASE_BRANCH, head, title, body, label }) {
    if (base !== BASE_BRANCH) throw new RepoRefusedError(`Refusing base "${base}": PRs always target ${BASE_BRANCH}`);
    await assertOurFork(repo);
    await waitForPrSlot();
    await gh(["label", "create", label, "--repo", repo, "--force", "--color", LABEL_COLOR, "--description", LABEL_DESCRIPTION]);
    const out = await gh([
      "pr", "create", "--repo", repo, "--base", BASE_BRANCH, "--head", head,
      "--title", title, "--body", body, "--label", label, "--draft"
    ]);
    const url = out.trim().split("\n").pop() ?? "";
    const match = PR_URL.exec(url);
    if (!match) throw new Error("gh pr create did not print a pull request URL");
    return { repo, number: Number(match[1]), url, isDraft: true, headRefName: head, createdAt: new Date(now()).toISOString() };
  }

  /**
   * @param {Pick<PullRequest, "repo" | "number">} pr
   * @returns {Promise<void>}
   */
  async function markReady({ repo, number }) {
    await assertOurFork(repo);
    await gh(["pr", "ready", String(number), "--repo", repo]);
  }

  /**
   * @param {{ repo: string, number: number, comment: string }} args
   * @returns {Promise<void>}
   */
  async function closePr({ repo, number, comment }) {
    await assertOurFork(repo);
    await gh(["pr", "close", String(number), "--repo", repo, "--comment", comment]);
  }

  /**
   * Reads one repository endpoint with GET. Only paths under repos/<owner>/<name> are allowed.
   * @param {string} repo
   * @param {string} [suffix] For example "/actions/permissions".
   * @returns {Promise<any>} The parsed JSON answer.
   */
  async function getRepoJson(repo, suffix = "") {
    assertRepoFormat(repo);
    if (suffix && (!SUFFIX_FORMAT.test(suffix) || suffix.includes(".."))) throw new RepoRefusedError(`Refusing API path "${suffix}"`);
    return JSON.parse(await gh(["api", `repos/${repo}${suffix}`]));
  }

  /**
   * @param {string} repo
   * @param {string} prUrl A pull request of that repo.
   * @returns {Promise<string>} Its diff.
   */
  async function getPrDiff(repo, prUrl) {
    assertRepoFormat(repo);
    const number = PR_URL.exec(prUrl)?.[1];
    if (!number || prUrl.trim() !== `https://github.com/${repo}/pull/${number}`) {
      throw new RepoRefusedError(`Refusing ${prUrl}: not a pull request of ${repo}`);
    }
    return gh(["pr", "diff", number, "--repo", repo]);
  }

  return { listPrsByLabel, findPrByLabel, createDraftPr, markReady, closePr, assertOurFork, getRepoJson, getPrDiff };
}
