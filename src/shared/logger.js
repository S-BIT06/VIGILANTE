// @ts-check
import { redact } from "./redact.js";

/**
 * @typedef {Object} LoggerOptions
 * @property {string} component
 * @property {string} [workerId]
 * @property {NodeJS.WritableStream} [stream]
 * @property {string[]} [secrets]
 * @property {Record<string, any>} [fields]
 */

/**
 * @typedef {Object} LoggerInstance
 * @property {(msg: string, callFields?: Record<string, any>) => void} info
 * @property {(msg: string, callFields?: Record<string, any>) => void} warn
 * @property {(msg: string, callFields?: Record<string, any>) => void} error
 * @property {(childFields?: Record<string, any>) => LoggerInstance} child
 */

/**
 * Turns an Error into a plain, redacted object: name, message, at most 15 stack lines.
 * @param {Error} err
 * @param {string[]} secrets
 * @returns {{ name: string, message: string, stack: string[] }}
 */
function describeError(err, secrets) {
  const stack = typeof err.stack === "string" && err.stack ? err.stack.split("\n") : [String(err.message)];
  return {
    name: redact(String(err.name), secrets),
    message: redact(String(err.message), secrets),
    stack: stack.slice(0, 15).map((line) => redact(line, secrets))
  };
}

/**
 * Copies a value into a JSON-safe form while redacting every string value and key.
 * BigInt becomes a string, a circular reference becomes "[Circular]", an Error is described,
 * a Date keeps its ISO form. Never throws for odd values (throwing getters become a marker).
 * @param {any} value
 * @param {string[]} secrets
 * @param {Set<object>} ancestors Objects on the path from the root to this value.
 * @returns {any}
 */
function sanitize(value, secrets, ancestors) {
  switch (typeof value) {
    case "string":
      return redact(value, secrets);
    case "bigint":
      return redact(value.toString(), secrets);
    case "number":
    case "boolean":
      return value;
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
    default:
      break;
  }
  if (value === null) return null;
  if (value instanceof Error) return describeError(value, secrets);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (ancestors.has(value)) return "[Circular]";
  ancestors.add(value);
  try {
    if (typeof value.toJSON === "function") {
      const json = value.toJSON();
      if (json !== value) return sanitize(json, secrets, ancestors);
    }
    if (Array.isArray(value)) {
      return value.map((item) => {
        const out = sanitize(item, secrets, ancestors);
        return out === undefined ? null : out;
      });
    }
    /** @type {Record<string, any>} */
    const copy = {};
    for (const key of Object.keys(value)) {
      let item;
      try {
        item = value[key];
      } catch {
        item = "[Unreadable]";
      }
      const out = sanitize(item, secrets, ancestors);
      if (out !== undefined) copy[redact(key, secrets)] = out;
    }
    return copy;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * @param {LoggerOptions} options
 * @returns {LoggerInstance}
 */
export function createLogger({ component, workerId = "control", stream = process.stdout, secrets = [], fields = {} }) {
  const baseFields = { ...fields };

  /**
   * @param {string} level
   * @param {string} msg
   * @param {Record<string, any>} [callFields={}]
   */
  function log(level, msg, callFields = {}) {
    const at = new Date().toISOString();
    let line;
    try {
      const record = {
        ...baseFields,
        ...callFields,
        at,
        level,
        component,
        worker: workerId,
        msg
      };
      line = JSON.stringify(sanitize(record, secrets, new Set()));
    } catch {
      // Logging must never crash the caller: fall back to a minimal, redacted line.
      try {
        line = JSON.stringify({
          at,
          level,
          component,
          worker: workerId,
          msg: redact(String(msg), secrets),
          logError: "unserializable record"
        });
      } catch {
        return;
      }
    }
    try {
      stream.write(line + "\n");
    } catch {
      // A broken stream must not take the worker down either.
    }
  }

  return {
    /**
     * @param {string} msg
     * @param {Record<string, any>} [callFields={}]
     */
    info(msg, callFields = {}) {
      log("info", msg, callFields);
    },
    /**
     * @param {string} msg
     * @param {Record<string, any>} [callFields={}]
     */
    warn(msg, callFields = {}) {
      log("warn", msg, callFields);
    },
    /**
     * @param {string} msg
     * @param {Record<string, any>} [callFields={}]
     */
    error(msg, callFields = {}) {
      log("error", msg, callFields);
    },
    /**
     * @param {Record<string, any>} [childFields={}]
     * @returns {LoggerInstance}
     */
    child(childFields = {}) {
      return createLogger({
        component,
        workerId,
        stream,
        secrets,
        fields: { ...baseFields, ...childFields }
      });
    }
  };
}
