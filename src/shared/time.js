// @ts-check

/**
 * Polls until the condition holds.
 * @param {() => Promise<boolean>} condition
 * @param {{ timeoutMs?: number, intervalMs?: number, what?: string }} [options]
 * @returns {Promise<void>} Rejects when the condition is still false at the deadline.
 */
export async function waitFor(condition, { timeoutMs = 60_000, intervalMs = 100, what = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleepUnlessAborted(intervalMs);
  }
}

/**
 * Waits for ms, or until the signal is aborted, whichever comes first. Never rejects.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleepUnlessAborted(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Formats a date into "11:05 PM" style text in Asia/Kolkata timezone.
 * Normalizes narrow no-break spaces (U+202F) to normal spaces.
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function formatIst(date = new Date()) {
  const options = /** @type {Intl.DateTimeFormatOptions} */ ({
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
  const formatted = new Intl.DateTimeFormat("en-US", options).format(date);
  return formatted.replace(/\u202F/g, " ");
}
