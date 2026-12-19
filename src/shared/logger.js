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
    const record = {
      ...baseFields,
      ...callFields,
      at: new Date().toISOString(),
      level,
      component,
      worker: workerId,
      msg
    };

    if (record.err instanceof Error) {
      const err = record.err;
      const rawStack = err.stack ? err.stack.split("\n") : [err.message];
      const stackLines = rawStack.slice(0, 15).map(line => redact(line, secrets));
      record.err = {
        name: redact(err.name, secrets),
        message: redact(err.message, secrets),
        stack: stackLines
      };
    }

    const jsonStr = JSON.stringify(record);
    const safeStr = redact(jsonStr, secrets);
    stream.write(safeStr + "\n");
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
