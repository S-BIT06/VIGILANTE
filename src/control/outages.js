// @ts-check

/**
 * The outages of a job (docs/ARCHITECTURE.md section 6). The control process records an 'outage'
 * event, { from, to, seconds }, when the whole machine was away. The report and `npm run status`
 * read them back here. Pure functions: no database, no clock.
 */

/**
 * @typedef {Object} Outage
 * @property {Date} from The control process's last pass before the gap (database time).
 * @property {Date} to The first pass after it (database time).
 * @property {number} seconds
 */

/**
 * @typedef {Object} Stretch
 * @property {Date} from
 * @property {Date} to
 * @property {number} seconds
 */

/**
 * @param {unknown} value
 * @returns {Date|null} Null when the value is not a valid time.
 */
function toDate(value) {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * @param {Array<{ kind: string, detail?: Record<string, any>|null }>} events
 * @returns {Outage[]} The 'outage' events that carry a valid start and end after it, oldest start first.
 */
export function parseOutages(events) {
  /** @type {Outage[]} */
  const outages = [];
  for (const event of events) {
    if (event.kind !== "outage") continue;
    const from = toDate(event.detail?.from);
    const to = toDate(event.detail?.to);
    if (!from || !to || to.getTime() <= from.getTime()) continue;
    outages.push({ from, to, seconds: Math.round((to.getTime() - from.getTime()) / 1000) });
  }
  return outages.sort((a, b) => a.from.getTime() - b.from.getTime());
}

/**
 * @param {Outage[]} outages
 * @returns {number} Seconds of downtime. Outages that overlap are counted once.
 */
export function totalDowntimeSeconds(outages) {
  let total = 0;
  let reach = -Infinity;
  for (const { from, to } of outages) {
    const start = Math.max(from.getTime(), reach);
    if (to.getTime() > start) total += to.getTime() - start;
    reach = Math.max(reach, to.getTime());
  }
  return Math.round(total / 1000);
}

/**
 * The longest span of the run with no outage in it. It does not know when a person stepped in.
 * @param {Date} runStart
 * @param {Date} runEnd
 * @param {Outage[]} outages
 * @returns {Stretch}
 */
export function longestUnattendedStretch(runStart, runEnd, outages) {
  /** @type {Stretch} */
  let best = { from: runStart, to: runStart, seconds: 0 };
  let cursor = runStart.getTime();
  /** @param {number} to */
  const consider = (to) => {
    const seconds = Math.round((to - cursor) / 1000);
    if (seconds > best.seconds) best = { from: new Date(cursor), to: new Date(to), seconds };
  };
  for (const { from, to } of outages) {
    if (to.getTime() <= cursor) continue;
    if (from.getTime() >= runEnd.getTime()) break;
    consider(from.getTime());
    cursor = Math.max(cursor, to.getTime());
  }
  consider(runEnd.getTime());
  return best;
}

/**
 * @param {number} seconds
 * @returns {number} Minutes with one decimal.
 */
export function toMinutes(seconds) {
  return Math.round((seconds / 60) * 10) / 10;
}

/**
 * @param {number} seconds
 * @returns {string} "7 h 12 min", or "45 min" under an hour; whole minutes, rounded.
 */
export function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}
