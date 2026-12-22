// @ts-check
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Test support, not a test: a fake fetch that serves the recorded SonarQube responses in
 * test/fixtures/sonar/, and a scenario of issues derived from those real ones.
 */

const FIXTURES = new URL("../fixtures/sonar/", import.meta.url);

/**
 * @param {string} name File name inside test/fixtures/sonar/.
 * @returns {Promise<any>}
 */
export async function readFixture(name) {
  return JSON.parse(await readFile(new URL(name, FIXTURES), "utf8"));
}

/**
 * @param {unknown} body
 * @param {number} [status]
 * @returns {Response}
 */
export function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * @typedef {Object} RecordedCall
 * @property {URL} url
 * @property {Record<string, string>} headers
 */

/**
 * @param {(url: URL) => Response | Promise<Response>} handler
 * @returns {{ fetch: typeof fetch, calls: RecordedCall[] }}
 */
export function createFakeFetch(handler) {
  /** @type {RecordedCall[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const fakeFetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, headers: /** @type {Record<string, string>} */ (init?.headers ?? {}) });
    return handler(url);
  };
  return { fetch: fakeFetch, calls };
}

/**
 * Serves one page of `allIssues`, the way /api/issues/search does.
 * @param {URL} url
 * @param {any[]} allIssues
 * @param {number} maxPageSize Smaller than the requested ps, to force several pages.
 * @returns {Response}
 */
export function pagedIssues(url, allIssues, maxPageSize) {
  const page = Number(url.searchParams.get("p") ?? 1);
  const pageSize = Math.min(Number(url.searchParams.get("ps") ?? 100), maxPageSize);
  const issues = allIssues.slice((page - 1) * pageSize, page * pageSize);
  const paging = { pageIndex: page, pageSize, total: allIssues.length };
  return json({ total: allIssues.length, p: page, ps: pageSize, paging, issues });
}

/**
 * @param {any} base A real issue from the fixtures.
 * @param {{ key: string, rule: string, file: string, line: number, message: string, projectKey: string, impacts: Array<{ softwareQuality: string, severity: string }> }} fields
 * @returns {any} The real issue with only these fields changed.
 */
function deriveIssue(base, { key, rule, file, line, message, projectKey, impacts }) {
  const textRange = { ...base.textRange, startLine: line, endLine: line };
  return { ...base, key, rule, component: `${projectKey}:${file}`, line, textRange, message, impacts };
}

const MAINTAINABILITY_MEDIUM = [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }];
const MAINTAINABILITY_LOW = [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }];
const VAR_MESSAGE = "Replace this var with let or const.";

/**
 * The issues a planner run sees: the 8 real ones from the fixtures, plus 15 derived ones shaped like
 * the target repo. Expected result with test files for lib/each.js only:
 * 23 found, 10 safe (lib/each.js 7, lib/internal/wrap.js 2, lib/map.js 1), 13 unsafe.
 * @returns {Promise<{ projectKey: string, issues: any[], ruleResponse: any }>}
 */
export async function buildScenario() {
  const page1 = await readFixture("issues-search-page1.json");
  const page2 = await readFixture("issues-search-page2.json");
  const real = new Map([...page1.issues, ...page2.issues].map((issue) => [issue.key, issue]));
  const base = (await readFixture("issues-search-maintainability.json")).issues[1];
  const projectKey = base.project;

  /** @param {string} key @param {string} file @param {number} line @param {Partial<Parameters<typeof deriveIssue>[1]>} [extra] */
  const s3504 = (key, file, line, extra = {}) =>
    deriveIssue(base, {
      key, rule: "javascript:S3504", file, line, message: VAR_MESSAGE, projectKey, impacts: MAINTAINABILITY_MEDIUM, ...extra
    });

  const each = [10, 20, 30, 40, 50, 60, 70].map((line) => s3504(`each-${line}`, "lib/each.js", line));
  const derived = [
    ...each,
    s3504("wrap-1", "lib/internal/wrap.js", 5, { impacts: MAINTAINABILITY_LOW }),
    s3504("wrap-2", "lib/internal/wrap.js", 9, { impacts: MAINTAINABILITY_LOW }),
    s3504("map-1", "lib/map.js", 3),
    s3504("excluded-1", "lib/excluded.js", 3),
    s3504("high-1", "lib/high.js", 3, { impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "HIGH" }] }),
    s3504("reliability-1", "lib/reliability.js", 3, { impacts: [{ softwareQuality: "RELIABILITY", severity: "MEDIUM" }] }),
    s3504("outside-1", "tools/build.js", 3),
    deriveIssue(base, {
      key: "nan-1", rule: "javascript:S7773", file: "lib/nan.js", line: 4, projectKey,
      message: "Prefer `Number.isNaN` over `isNaN`.", impacts: MAINTAINABILITY_LOW
    })
  ];
  return {
    projectKey,
    issues: [...real.values(), ...derived],
    ruleResponse: await readFixture("rules-show-sample.json")
  };
}

/**
 * A fake SonarQube serving the scenario: paged issues and the recorded rule response for S3504.
 * @param {Awaited<ReturnType<typeof buildScenario>>} scenario
 * @returns {ReturnType<typeof createFakeFetch>}
 */
export function createScenarioFetch({ issues, ruleResponse }) {
  return createFakeFetch((url) => {
    if (url.pathname === "/api/issues/search") return pagedIssues(url, issues, 5);
    if (url.pathname === "/api/rules/show" && url.searchParams.get("key") === ruleResponse.rule.key) {
      return json(ruleResponse);
    }
    return json({ errors: [{ msg: "unexpected request" }] }, 404);
  });
}

/**
 * Creates the target repo checkout used by the scenario: only lib/each.js has its own test.
 * @param {string} repoDir
 * @returns {Promise<void>}
 */
export async function createTargetRepo(repoDir) {
  await mkdir(path.join(repoDir, "test"), { recursive: true });
  await mkdir(path.join(repoDir, "lib"), { recursive: true });
  await writeFile(path.join(repoDir, "test", "each.js"), "// each tests\n");
}
