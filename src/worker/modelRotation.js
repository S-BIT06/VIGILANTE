// @ts-check

/**
 * Which Tirion model a worker uses now (docs/ARCHITECTURE.md section 6, quota). TIRION_MODELS lists
 * models in order of preference. When one runs out of quota the worker moves to the next and
 * stays there; once an hour it goes back to the first, which may have recovered. The state lives
 * in this worker's memory only: a restarted worker starts again at the first model.
 */

/** @typedef {import("../shared/config.js").ModelChoice} ModelChoice */

export const RESET_INTERVAL_MS = 3_600_000;

/**
 * @typedef {Object} ModelRotation
 * @property {() => ModelChoice|null} current The model to use now, or null when none is configured.
 * @property {() => ModelChoice|null} advance Moves to the next model (wrapping) and returns it.
 * @property {number} size How many models there are.
 */

/**
 * @param {ModelChoice} choice
 * @returns {string} "<profile>:<model>", the form TIRION_MODELS uses.
 */
export function modelLabel(choice) {
  return `${choice.profile}:${choice.model}`;
}

/**
 * @param {{ models: ReadonlyArray<ModelChoice>, clock?: () => number, resetMs?: number }} options
 * @returns {ModelRotation}
 */
export function createModelRotation({ models, clock = Date.now, resetMs = RESET_INTERVAL_MS }) {
  let index = 0;
  let lastReset = clock();

  /** Goes back to the first model, at most once per `resetMs`. */
  function resetIfDue() {
    if (clock() - lastReset < resetMs) return;
    lastReset = clock();
    index = 0;
  }

  return {
    size: models.length,
    current() {
      if (models.length === 0) return null;
      resetIfDue();
      return models[index];
    },
    advance() {
      if (models.length === 0) return null;
      index = (index + 1) % models.length;
      return models[index];
    }
  };
}

/**
 * Arguments that select a model for one Tirion run.
 * @param {ModelChoice|null} choice
 * @returns {string[]}
 */
export function modelArgs(choice) {
  if (!choice) return [];
  return ["--build-provider-profile", choice.profile, "--build-base-model", choice.model];
}
