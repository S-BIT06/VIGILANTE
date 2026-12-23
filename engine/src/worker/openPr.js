// @ts-check
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fencedUpdate, recordEvent } from "../shared/db.js";
import { BASE_BRANCH, createGithub, labelFor } from "../shared/github.js";
import { trimTrailingSlashes } from "../shared/sonar.js";
import { runGit } from "./git.js";
import { DEFAULT_BASE_REF } from "./worktree.js";

/**
 * Opens the PR of a verified task, or finds the one that already exists (docs/ARCHITECTURE.md
 * sections 6 and 10). The PR label is the key: after a takeover the same task never gets a
 * second PR, and if two exist anyway the one of the newest ticket stays.
 */

/**
 * @typedef {import("../shared/github.js").PullRequest} PullRequest
 */

/**
 * @typedef {Object} OpenPrTask
 * @property {string|number} id
 * @property {string|number} job_id
 * @property {string|number} ticket
 * @property {string} file
 */

/**
 * @typedef {Object} OpenPrIssue
 * @property {string} issue_key
 * @property {string} rule
 * @property {string} rule_name
 * @property {number} line
 */

/**
 * @typedef {Object} OpenPrDeps
 * @property {string} repo The fork, "owner/name".
 * @property {string} sonarHostUrl
 * @property {string} projectKey
 * @property {string} workerId
 * @property {Pick<ReturnType<typeof createGithub>, "listPrsByLabel" | "createDraftPr" | "markReady" | "closePr">} github
 * @property {(args: { commit: string, file: string }) => Promise<{ added: number, deleted: number }>} diffStat
 * @property {(args: { taskId: string|number, ticket: string|number, fields: Record<string, string|number|null> }) => Promise<boolean>} fencedUpdate
 * @property {(kind: string, detail: Record<string, any>) => Promise<void>} recordEvent
 * @property {() => Promise<string>} readTemplate
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * @typedef {{ result: "opened" | "reused", pr: { number: number, url: string }, closed: number[] }
 *   | { result: "fenced" }} OpenPrResult
 * "fenced": the ticket is stale. The PR exists, but nothing was written to the task.
 */

export const DEFAULT_BODY_TEMPLATE_PATH = fileURLToPath(new URL("../../prompts/pr-body.md", import.meta.url));

/**
 * @param {string} headRefName For example "fix/task-7-t42".
 * @returns {number} The ticket in the branch name, or -1 when there is none.
 */
export function ticketOfBranch(headRefName) {
  const match = /-t(\d+)$/.exec(headRefName);
  return match ? Number(match[1]) : -1;
}

/**
 * The PR to keep out of several with one label: the newest ticket's, and for equal tickets
 * the one opened last.
 * @param {PullRequest[]} prs At least one.
 * @returns {PullRequest}
 */
export function pickPrToKeep(prs) {
  return prs.slice(1).reduce((best, pr) => {
    const byTicket = ticketOfBranch(pr.headRefName) - ticketOfBranch(best.headRefName);
    if (byTicket !== 0) return byTicket > 0 ? pr : best;
    return pr.number > best.number ? pr : best;
  }, prs[0]);
}

/**
 * @param {OpenPrDeps} deps
 * @param {OpenPrIssue} issue
 * @returns {string} One bullet of the PR body, with a link to the issue in SonarQube.
 */
function issueLine(deps, issue) {
  const host = trimTrailingSlashes(deps.sonarHostUrl);
  const link = `${host}/project/issues?id=${encodeURIComponent(deps.projectKey)}&open=${encodeURIComponent(issue.issue_key)}`;
  return `- ${issue.rule} ${issue.rule_name} (line ${issue.line}) — ${link}`;
}

/**
 * Fills the PR body template in one pass, so a value holding a placeholder is not expanded.
 * @param {{ template: string, deps: OpenPrDeps, task: OpenPrTask, issues: OpenPrIssue[], attempt: number, stat: { added: number, deleted: number } }} args
 * @returns {string}
 */
export function renderPrBody({ template, deps, task, issues, attempt, stat }) {
  /** @type {Record<string, string>} */
  const values = {
    file: task.file,
    issues: issues.map((issue) => issueLine(deps, issue)).join("\n"),
    summary: `${task.file}: +${stat.added} −${stat.deleted} lines`,
    lines: String(stat.added + stat.deleted),
    attempts: String(attempt),
    worker: deps.workerId,
    ticket: String(task.ticket)
  };
  return template.replaceAll(/\{(file|issues|summary|lines|attempts|worker|ticket)\}/g, (_match, key) => values[key]);
}

/**
 * Closes every PR but the one to keep, each with a comment, and records one event.
 * @param {{ deps: OpenPrDeps, task: OpenPrTask, keep: PullRequest, others: PullRequest[] }} args
 * @returns {Promise<number[]>} Numbers of the closed PRs.
 */
async function closeDuplicates({ deps, task, keep, others }) {
  for (const pr of others) {
    await deps.github.closePr({
      repo: deps.repo,
      number: pr.number,
      comment: `Closing as a duplicate of #${keep.number}, which belongs to a newer ticket of the same task.`
    });
  }
  const closed = others.map((pr) => pr.number);
  await deps.recordEvent("duplicate_pr", { kept: keep.number, closed });
  deps.log?.("duplicate PRs closed", { task: task.id, kept: keep.number, closed });
  return closed;
}

/**
 * @param {{ task: OpenPrTask, issues: OpenPrIssue[], branch: string, commit: string, attempt: number, deps: OpenPrDeps }} args
 * @returns {Promise<PullRequest>} A new draft PR.
 */
async function createPr({ task, issues, branch, commit, attempt, deps }) {
  const [template, stat] = await Promise.all([deps.readTemplate(), deps.diffStat({ commit, file: task.file })]);
  return deps.github.createDraftPr({
    repo: deps.repo,
    base: BASE_BRANCH,
    head: branch,
    title: `Fix SonarQube issues in ${task.file}`,
    body: renderPrBody({ template, deps, task, issues, attempt, stat }),
    label: labelFor(String(task.id))
  });
}

/**
 * Makes sure the task has exactly one open, ready PR, and records it on the task row.
 * @param {{ task: OpenPrTask, issues: OpenPrIssue[], branch: string, commit: string, attempt: number, deps: OpenPrDeps }} args
 * @returns {Promise<OpenPrResult>}
 */
export async function openOrReusePr({ task, issues, branch, commit, attempt, deps }) {
  const existing = await deps.github.listPrsByLabel({ repo: deps.repo, label: labelFor(String(task.id)) });
  /** @type {PullRequest} */
  let pr;
  /** @type {number[]} */
  let closed = [];
  if (existing.length === 0) {
    pr = await createPr({ task, issues, branch, commit, attempt, deps });
  } else {
    pr = pickPrToKeep(existing);
    const others = existing.filter((candidate) => candidate.number !== pr.number);
    if (others.length > 0) closed = await closeDuplicates({ deps, task, keep: pr, others });
  }
  if (pr.isDraft) await deps.github.markReady(pr);
  const saved = await deps.fencedUpdate({
    taskId: task.id,
    ticket: task.ticket,
    fields: { pr_url: pr.url, step: "pr_open", status: "done" }
  });
  if (!saved) return { result: "fenced" };
  return { result: existing.length === 0 ? "opened" : "reused", pr: { number: pr.number, url: pr.url }, closed };
}

/**
 * @param {string} numstat Output of `git diff --numstat`: "added<TAB>deleted<TAB>path" per line.
 * @returns {{ added: number, deleted: number }} Binary files count as 0.
 */
export function parseNumstat(numstat) {
  let added = 0;
  let deleted = 0;
  for (const line of numstat.split("\n")) {
    const [a, d] = line.split("\t");
    added += Number(a) || 0;
    deleted += Number(d) || 0;
  }
  return { added, deleted };
}

/**
 * Wires the real GitHub client, git and database calls.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, task: Pick<OpenPrTask, "id"|"job_id">, ticket: string|number, repoDir?: string, github?: OpenPrDeps["github"], log?: OpenPrDeps["log"] }} args
 * @returns {OpenPrDeps}
 */
export function createOpenPrDeps({ config, pool, task, ticket, repoDir = config.targetRepoDir, github, log }) {
  const resolvedRepo = path.resolve(repoDir);
  return {
    repo: config.github.targetRepo,
    sonarHostUrl: config.sonar.hostUrl,
    projectKey: config.sonar.targetProjectKey,
    workerId: config.workerId,
    github: github ?? createGithub({ token: config.github.token, owner: config.github.owner }),
    diffStat: async ({ commit, file }) =>
      parseNumstat(await runGit(["diff", "--numstat", `${DEFAULT_BASE_REF}...${commit}`, "--", file], { cwd: resolvedRepo })),
    fencedUpdate: (args) => fencedUpdate(pool, args),
    recordEvent: (kind, detail) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: config.workerId, ticket, kind, detail }),
    readTemplate: () => readFile(DEFAULT_BODY_TEMPLATE_PATH, "utf8"),
    log
  };
}
