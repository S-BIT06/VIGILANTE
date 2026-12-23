// @ts-check
import { createFakeFetch, createScenarioFetch, json } from "./fakeSonar.js";

/**
 * Test support, not a test: the scenario fake plus the endpoints the Pre-scan asks about.
 * @typedef {Object} PrescanFakeOptions
 * @property {boolean} [tokenValid] Default true. False answers 401 on the token check.
 * @property {boolean} [projectExists] Default true. False answers 404 for the project.
 * @property {number} [analyses] Analyses of main. Default 3.
 */

/**
 * @param {Awaited<ReturnType<typeof import("./fakeSonar.js").buildScenario>>} scenario
 * @param {PrescanFakeOptions} [options]
 * @returns {ReturnType<typeof createFakeFetch>}
 */
export function createPrescanFetch(scenario, { tokenValid = true, projectExists = true, analyses = 3 } = {}) {
  const base = createScenarioFetch(scenario);
  return createFakeFetch(async (url) => {
    switch (url.pathname) {
      case "/api/authentication/validate":
        return tokenValid ? json({ valid: true }) : json({ errors: [{ msg: "unauthorized" }] }, 401);
      case "/api/components/show":
        return projectExists ? json({ component: { key: url.searchParams.get("component") } }) : json({ errors: [{ msg: "not found" }] }, 404);
      case "/api/project_analyses/search":
        return json({ analyses: Array.from({ length: analyses }, (_, i) => ({ key: `a${i}`, date: "2026-12-19T10:00:00+0000" })) });
      default:
        return base.fetch(url.toString());
    }
  });
}
