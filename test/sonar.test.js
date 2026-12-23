// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SonarError,
  createSonarClient,
  toBareRuleKey,
  toSonarRuleKey,
  trimTrailingSlashes
} from "../src/shared/sonar.js";
import { createFakeFetch, json, pagedIssues, readFixture } from "./support/fakeSonar.js";

const TOKEN = "fake-test-token-not-a-secret";
const HOST = "https://sonar.example.test";

/**
 * @param {typeof fetch} fetch
 * @param {Partial<Parameters<typeof createSonarClient>[0]>} [extra]
 */
function makeClient(fetch, extra = {}) {
  /** @type {number[]} */
  const sleeps = [];
  const client = createSonarClient({
    hostUrl: HOST,
    token: TOKEN,
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra
  });
  return { client, sleeps };
}

describe("shared/sonar rule keys", () => {
  it("adds the javascript prefix only to bare keys", () => {
    assert.equal(toSonarRuleKey("S3504"), "javascript:S3504");
    assert.equal(toSonarRuleKey("javascript:S3504"), "javascript:S3504");
  });

  it("strips the prefix", () => {
    assert.equal(toBareRuleKey("javascript:S3504"), "S3504");
    assert.equal(toBareRuleKey("S3504"), "S3504");
  });
});

describe("shared/sonar searchIssues", () => {
  it("reads every page of the recorded responses and drops repeated keys", async () => {
    const page1 = await readFixture("issues-search-page1.json");
    const page2 = await readFixture("issues-search-page2.json");
    const { fetch, calls } = createFakeFetch((url) => {
      const page = url.searchParams.get("p");
      if (page === "1") return json(page1);
      if (page === "2") return json(page2);
      return json({ ...page2, issues: [], paging: { ...page2.paging, pageIndex: 3 } });
    });
    const { client } = makeClient(fetch);

    const issues = await client.searchIssues({ projectKey: page1.issues[0].project });

    const expected = new Set([...page1.issues, ...page2.issues].map((issue) => issue.key));
    assert.deepEqual(new Set(issues.map((issue) => issue.key)), expected);
    assert.equal(issues.length, expected.size);
    assert.deepEqual(calls.map((call) => call.url.searchParams.get("p")), ["1", "2", "3"]);
  });

  it("sends impact parameters, the prefixed rules and the token only as a header", async () => {
    const { fetch, calls } = createFakeFetch((url) => pagedIssues(url, [], 500));
    const { client } = makeClient(fetch, { organization: "my-org" });

    await client.searchIssues({
      projectKey: "my-project",
      branch: "fix/x",
      rules: ["S3504", "javascript:S7773"],
      components: ["my-project:lib/each.js"],
      impactSoftwareQualities: ["MAINTAINABILITY"],
      impactSeverities: ["LOW", "MEDIUM"]
    });

    assert.equal(calls.length, 1);
    const { url, headers } = calls[0];
    assert.equal(url.origin + url.pathname, `${HOST}/api/issues/search`);
    const params = Object.fromEntries(url.searchParams);
    assert.deepEqual(params, {
      projects: "my-project",
      organization: "my-org",
      branch: "fix/x",
      rules: "javascript:S3504,javascript:S7773",
      components: "my-project:lib/each.js",
      impactSoftwareQualities: "MAINTAINABILITY",
      impactSeverities: "LOW,MEDIUM",
      resolved: "false",
      p: "1",
      ps: "500"
    });
    assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(!url.href.includes(TOKEN));
    assert.ok(!("types" in params) && !("severities" in params));
  });

  it("omits parameters that are not set and accepts a trailing slash on the host", async () => {
    const { fetch, calls } = createFakeFetch((url) => pagedIssues(url, [], 500));
    const { client } = makeClient(fetch, { hostUrl: `${HOST}/` });
    await client.searchIssues({ projectKey: "p", rules: [], resolved: true });
    assert.equal(calls[0].url.href, `${HOST}/api/issues/search?projects=p&resolved=true&p=1&ps=500`);
  });

  it("stops once the reported total has been read", async () => {
    const all = [{ key: "a" }, { key: "b" }, { key: "c" }];
    const { fetch, calls } = createFakeFetch((url) => pagedIssues(url, all, 2));
    const { client } = makeClient(fetch);
    const issues = await client.searchIssues({ projectKey: "p" });
    assert.deepEqual(issues.map((issue) => issue.key), ["a", "b", "c"]);
    assert.equal(calls.length, 2);
  });

  it("refuses to page past the 10,000 result limit of SonarQube", async () => {
    const { fetch } = createFakeFetch((url) => {
      const page = Number(url.searchParams.get("p"));
      const issues = Array.from({ length: 500 }, (_, i) => ({ key: `k-${page}-${i}` }));
      return json({ paging: { total: 20_000 }, issues });
    });
    const { client } = makeClient(fetch);
    await assert.rejects(client.searchIssues({ projectKey: "p" }), /More than 10000 issues/);
  });

  it("reads the total from the top level when there is no paging object", async () => {
    const { fetch } = createFakeFetch(() => json({ total: 1, issues: [{ key: "only" }] }));
    const { client } = makeClient(fetch);
    assert.equal((await client.searchIssues({ projectKey: "p" })).length, 1);
  });

  it("returns nothing for a response with no issues field", async () => {
    const { fetch } = createFakeFetch(() => json({}));
    const { client } = makeClient(fetch);
    assert.deepEqual(await client.searchIssues({ projectKey: "p" }), []);
  });
});

describe("shared/sonar getRule", () => {
  it("returns the rule name from the recorded response and caches it per client", async () => {
    const rule = await readFixture("rules-show-sample.json");
    const { fetch, calls } = createFakeFetch(() => json(rule));
    const { client } = makeClient(fetch, { organization: "my-org" });

    const first = await client.getRule("S3504");
    const second = await client.getRule("javascript:S3504");

    assert.deepEqual(first, { name: rule.rule.name });
    assert.equal(second, first);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.searchParams.get("key"), "javascript:S3504");
    assert.equal(calls[0].url.searchParams.get("organization"), "my-org");
  });

  it("does not cache a failed lookup", async () => {
    const rule = await readFixture("rules-show-sample.json");
    let fail = true;
    const { fetch, calls } = createFakeFetch(() => (fail ? json({}, 404) : json(rule)));
    const { client } = makeClient(fetch);

    await assert.rejects(client.getRule("S3504"), { status: 404 });
    fail = false;
    assert.deepEqual(await client.getRule("S3504"), { name: rule.rule.name });
    assert.equal(calls.length, 2);
  });
});

describe("shared/sonar other endpoints", () => {
  it("lists the analyses of a branch", async () => {
    const sample = await readFixture("project-analyses-sample.json");
    const { fetch, calls } = createFakeFetch(() => json(sample));
    const { client } = makeClient(fetch);

    const analyses = await client.projectAnalyses({ projectKey: "p", branch: "fix/x" });

    assert.equal(analyses.length, sample.analyses.length);
    assert.equal(analyses[0].revision, sample.analyses[0].revision);
    assert.equal(calls[0].url.pathname, "/api/project_analyses/search");
    assert.equal(calls[0].url.searchParams.get("project"), "p");
    assert.equal(calls[0].url.searchParams.get("branch"), "fix/x");
  });

  it("reads a short-lived branch's analysis from the branch list, as SonarQube Cloud lists no analyses for it", async () => {
    const { fetch, calls } = createFakeFetch((url) =>
      url.pathname === "/api/project_analyses/search"
        ? json({ errors: [{ msg: "Branch 'fix/x' is not of type LONG" }] }, 400)
        : json({ branches: [
            { name: "main", isMain: true, analysisDate: "2026-12-23T05:22:00+0000", commit: { sha: "aaa" } },
            { name: "fix/x", isMain: false, type: "SHORT", branchId: "b1", analysisDate: "2026-12-23T12:11:39+0000", commit: { sha: "e67e6b9" } }
          ] }));
    const { client } = makeClient(fetch);

    assert.deepEqual(await client.projectAnalyses({ projectKey: "p", branch: "fix/x" }), [{ key: "b1", date: "2026-12-23T12:11:39+0000", revision: "e67e6b9" }]);
    assert.deepEqual(calls.map((c) => c.url.pathname), ["/api/project_analyses/search", "/api/project_branches/list"]);
    assert.deepEqual(await client.projectAnalyses({ projectKey: "p", branch: "fix/unseen" }), []);
  });

  it("returns an empty list when a project has no analyses", async () => {
    const { fetch } = createFakeFetch(() => json({}));
    const { client } = makeClient(fetch);
    assert.deepEqual(await client.projectAnalyses({ projectKey: "p" }), []);
  });

  it("reads the quality gate status", async () => {
    const sample = await readFixture("qualitygate-status-sample.json");
    const { fetch, calls } = createFakeFetch(() => json(sample));
    const { client } = makeClient(fetch);

    const status = await client.qualityGateStatus({ projectKey: "p", branch: "main" });

    assert.equal(status.status, "OK");
    assert.equal(calls[0].url.pathname, "/api/qualitygates/project_status");
    assert.equal(calls[0].url.searchParams.get("projectKey"), "p");
    assert.equal(calls[0].url.searchParams.get("branch"), "main");
  });

  it("lists background tasks of a component", async () => {
    const { fetch, calls } = createFakeFetch(() => json({ tasks: [{ id: "T1", status: "SUCCESS" }] }));
    const { client } = makeClient(fetch);
    assert.deepEqual(await client.ceActivity({ component: "p" }), [{ id: "T1", status: "SUCCESS" }]);
    assert.equal(calls[0].url.pathname, "/api/ce/activity");
    assert.equal(calls[0].url.searchParams.get("component"), "p");
  });

  it("sends the status and the earliest submission time when they are given", async () => {
    const { fetch, calls } = createFakeFetch(() => json({ tasks: [{ id: "T2", status: "FAILED", branch: "fix/task-1-t1" }] }));
    const { client } = makeClient(fetch);
    const tasks = await client.ceActivity({ component: "p", status: ["FAILED"], minSubmittedAt: "2026-12-20T10:00:00+0000" });
    assert.deepEqual(tasks, [{ id: "T2", status: "FAILED", branch: "fix/task-1-t1" }]);
    assert.equal(calls[0].url.searchParams.get("status"), "FAILED");
    assert.equal(calls[0].url.searchParams.get("minSubmittedAt"), "2026-12-20T10:00:00+0000");
  });

  it("returns an empty list when there is no activity", async () => {
    const { fetch } = createFakeFetch(() => json({}));
    const { client } = makeClient(fetch);
    assert.deepEqual(await client.ceActivity({ component: "p" }), []);
  });

  it("fails with the status and endpoint for the recorded unauthenticated response", async () => {
    const body = await readFixture("ce-activity-unauthenticated.json");
    const { fetch, calls } = createFakeFetch(() => json(body, 401));
    const { client, sleeps } = makeClient(fetch);

    await assert.rejects(client.ceActivity({ component: "p" }), (error) => {
      assert.ok(error instanceof SonarError);
      assert.equal(error.status, 401);
      assert.equal(error.endpoint, "/api/ce/activity");
      assert.equal(error.message, "SonarQube request failed: 401 /api/ce/activity");
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
    assert.equal(calls.length, 1, "a 401 is not retried");
    assert.deepEqual(sleeps, []);
  });
});

describe("shared/sonar retries", () => {
  it("retries 429 and 5xx with 1s, 2s backoff and then succeeds", async () => {
    const statuses = [429, 503];
    const { fetch, calls } = createFakeFetch(() => {
      const status = statuses.shift();
      return status ? json({}, status) : json({ tasks: [] });
    });
    const { client, sleeps } = makeClient(fetch);

    assert.deepEqual(await client.ceActivity({ component: "p" }), []);
    assert.equal(calls.length, 3);
    assert.deepEqual(sleeps, [1000, 2000]);
  });

  it("gives up after 5 tries, waiting 1s, 2s, 4s and 8s", async () => {
    const { fetch, calls } = createFakeFetch(() => json({}, 500));
    const { client, sleeps } = makeClient(fetch);

    await assert.rejects(client.ceActivity({ component: "p" }), { status: 500, endpoint: "/api/ce/activity" });
    assert.equal(calls.length, 5);
    assert.deepEqual(sleeps, [1000, 2000, 4000, 8000]);
  });

  it("does not retry other 4xx errors", async () => {
    const { fetch, calls } = createFakeFetch(() => json({}, 404));
    const { client, sleeps } = makeClient(fetch);
    await assert.rejects(client.qualityGateStatus({ projectKey: "p" }), { status: 404 });
    assert.equal(calls.length, 1);
    assert.deepEqual(sleeps, []);
  });

  it("turns a network failure into an error without the URL or the token", async () => {
    /** @type {typeof fetch} */
    const failing = async (input) => {
      throw new TypeError(`fetch failed for ${input} with ${TOKEN}`);
    };
    const { client } = makeClient(failing);

    await assert.rejects(client.ceActivity({ component: "p" }), (error) => {
      assert.ok(error instanceof SonarError);
      assert.equal(error.status, 0);
      assert.equal(error.message, "SonarQube request failed: network error /api/ce/activity");
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
  });
});

describe("shared/sonar pre-scan questions", () => {
  /**
   * @param {number} status
   * @param {unknown} [body]
   */
  function answering(status, body = {}) {
    return createFakeFetch(() => json(body, status));
  }

  it("says whether the token is valid, and fails on a server error", async () => {
    assert.equal(await makeClient(answering(200, { valid: true }).fetch).client.validateToken(), true);
    assert.equal(await makeClient(answering(200, { valid: false }).fetch).client.validateToken(), false);
    assert.equal(await makeClient(answering(401).fetch).client.validateToken(), false);
    await assert.rejects(makeClient(answering(400).fetch).client.validateToken(), /400/);
  });

  it("says whether the project exists, sending the organization", async () => {
    const found = answering(200, { component: {} });
    assert.equal(await makeClient(found.fetch, { organization: "my-org" }).client.projectExists("proj"), true);
    assert.equal(found.calls[0].url.searchParams.get("component"), "proj");
    assert.equal(found.calls[0].url.searchParams.get("organization"), "my-org");
    assert.equal(await makeClient(answering(404).fetch).client.projectExists("proj"), false);
    await assert.rejects(makeClient(answering(403).fetch).client.projectExists("proj"), /403/);
  });

  it("trimTrailingSlashes drops only trailing slashes and is fast on a long run", () => {
    assert.equal(trimTrailingSlashes("https://h.test///"), "https://h.test");
    assert.equal(trimTrailingSlashes("https://h.test/a/b"), "https://h.test/a/b");
    assert.equal(trimTrailingSlashes("///"), "");
    const started = Date.now();
    assert.equal(trimTrailingSlashes("/".repeat(50_000) + "x" + "/".repeat(50_000)), "/".repeat(50_000) + "x");
    assert.equal(trimTrailingSlashes("/".repeat(50_000) + "x"), "/".repeat(50_000) + "x");
    assert.ok(Date.now() - started < 1000);
  });

});
