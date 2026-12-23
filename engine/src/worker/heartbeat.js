// @ts-check

/**
 * The lease heartbeat of one claimed task (docs/ARCHITECTURE.md section 5). While a worker holds
 * a task it extends the lease every heartbeatMs. A false answer means another worker holds a
 * newer ticket: the heartbeat stops and tells the caller once.
 */

/**
 * @typedef {Object} HeartbeatOptions
 * @property {string|number} taskId
 * @property {string|number} ticket
 * @property {number} intervalMs
 * @property {(args: { taskId: string|number, ticket: string|number }) => Promise<boolean>} beat Extends the lease; false when the ticket is stale.
 * @property {() => void} onFenced Called once, when the ticket turned out to be stale.
 * @property {(error: unknown) => void} [onError] Called when a beat failed (database down). The next beat tries again.
 */

/**
 * @typedef {Object} Heartbeat
 * @property {() => void} stop Stops the timer. Safe to call more than once.
 * @property {() => boolean} isFenced
 */

/**
 * @param {HeartbeatOptions} options
 * @returns {Heartbeat}
 */
export function startHeartbeat({ taskId, ticket, intervalMs, beat, onFenced, onError }) {
  let stopped = false;
  let fenced = false;
  let inFlight = false;

  async function tick() {
    // A slow database must not stack up beats.
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      const alive = await beat({ taskId, ticket });
      if (!alive && !stopped) fence();
    } catch (error) {
      onError?.(error);
    } finally {
      inFlight = false;
    }
  }

  function fence() {
    fenced = true;
    stop();
    onFenced();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  }

  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { stop, isFenced: () => fenced };
}
