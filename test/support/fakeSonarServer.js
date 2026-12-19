// @ts-check
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import http from "node:http";
import { parseArgs, promisify } from "node:util";
import { pathToFileURL } from "node:url";

/**
 * Test support, not a test: a small local HTTP server that answers the SonarQube Cloud endpoints the
 * Verifier uses, for runs that need a real worker process (the pull-the-plug dry run and the tests
 * with two worker processes). It is a happy-path SonarQube:
 *   - the analysis of a branch has the revision the branch has in the local origin repository
 *     (so it is always "the analysis of exactly the pushed commit"), but only once `readyFile` exists;
 *   - the quality gate is OK; no issue is open on any branch.
 * Every request is appended to `requestLog` when one is given.
 */

const execFileAsync = promisify(execFile);

/**
 * @param {import("node:http").ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/**
 * @param {string} originDir Bare repository the workers push to.
 * @param {string} branch
 * @returns {Promise<string|null>} The commit of the branch, or null when the branch does not exist.
 */
async function branchRevision(originDir, branch) {
  try {
    const { stdout } = await execFileAsync("git", ["--git-dir", originDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * @param {{ originDir: string, readyFile?: string, onRequest?: (url: URL) => void }} options Read on every
 *   request, so a test that builds a new origin can point the same server at it.
 * @returns {import("node:http").Server} Not listening yet.
 */
export function createFakeSonarServer(options) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    options.onRequest?.(url);
    switch (url.pathname) {
      case "/api/project_analyses/search": {
        const ready = !options.readyFile || existsSync(options.readyFile);
        const revision = ready ? await branchRevision(options.originDir, url.searchParams.get("branch") ?? "") : null;
        sendJson(response, 200, { analyses: revision ? [{ key: `analysis-${revision.slice(0, 7)}`, date: new Date().toISOString(), revision }] : [] });
        return;
      }
      case "/api/qualitygates/project_status":
        sendJson(response, 200, { projectStatus: { status: "OK", conditions: [] } });
        return;
      case "/api/issues/search":
        sendJson(response, 200, { total: 0, p: 1, ps: 500, paging: { pageIndex: 1, pageSize: 500, total: 0 }, issues: [] });
        return;
      case "/api/ce/activity":
        sendJson(response, 200, { tasks: [] });
        return;
      default:
        sendJson(response, 404, { errors: [{ msg: `fake sonar: unexpected request ${url.pathname}` }] });
    }
  });
}

/**
 * Listens on a free local port.
 * @param {import("node:http").Server} server
 * @returns {Promise<number>} The port.
 */
export function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(/** @type {import("node:net").AddressInfo} */ (server.address()).port));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: { origin: { type: "string" }, "ready-file": { type: "string" }, "port-file": { type: "string" } }
  });
  if (!values.origin || !values["port-file"]) {
    process.stderr.write("usage: fakeSonarServer.js --origin <bare repo> --port-file <file> [--ready-file <file>]\n");
    process.exit(2);
  }
  const server = createFakeSonarServer({ originDir: values.origin, readyFile: values["ready-file"] });
  const port = await listen(server);
  await writeFile(values["port-file"], String(port));
}
