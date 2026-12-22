// @ts-check

/**
 * The night window (docs/ARCHITECTURE.md section 4): the developer gives it in IST ("23:00-07:00"),
 * the database stores UTC. IST is UTC+05:30 all year, so a fixed offset is exact.
 */

export const DEFAULT_WINDOW = "23:00-07:00";
const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const WINDOW_FORMAT = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

/**
 * @typedef {Object} WindowSpec
 * @property {number} startMinute Minutes after midnight IST.
 * @property {number} endMinute Minutes after midnight IST. Before startMinute: the window ends the next day.
 */

/**
 * @param {string} hours
 * @param {string} minutes
 * @returns {number|null} Minutes after midnight, or null when the time does not exist.
 */
function toMinutes(hours, minutes) {
  const h = Number(hours);
  const m = Number(minutes);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

/**
 * @param {string} text For example "23:00-07:00".
 * @returns {WindowSpec}
 */
export function parseWindow(text) {
  const match = WINDOW_FORMAT.exec(text);
  const startMinute = match ? toMinutes(match[1], match[2]) : null;
  const endMinute = match ? toMinutes(match[3], match[4]) : null;
  if (startMinute === null || endMinute === null) {
    throw new Error(`Invalid window "${text}": use HH:MM-HH:MM in IST, for example ${DEFAULT_WINDOW}`);
  }
  if (startMinute === endMinute) {
    throw new Error(`Invalid window "${text}": the start and the end are the same time`);
  }
  return { startMinute, endMinute };
}

/**
 * @param {Date} now
 * @param {number} dayOffset Days from the IST calendar day of `now`.
 * @param {number} minute Minutes after midnight IST.
 * @returns {Date}
 */
function istInstant(now, dayOffset, minute) {
  const istNow = now.getTime() + IST_OFFSET_MINUTES * MINUTE_MS;
  const istMidnight = Math.floor(istNow / (DAY_MINUTES * MINUTE_MS)) * DAY_MINUTES * MINUTE_MS;
  return new Date(istMidnight + (dayOffset * DAY_MINUTES + minute - IST_OFFSET_MINUTES) * MINUTE_MS);
}

/**
 * The window a job submitted at `now` belongs to: the one that is open now, otherwise the next one.
 * @param {WindowSpec} spec
 * @param {Date} now
 * @returns {{ start: Date, end: Date }} UTC instants.
 */
export function nextWindow({ startMinute, endMinute }, now) {
  const length = (endMinute - startMinute + DAY_MINUTES) % DAY_MINUTES;
  // Yesterday's window may still be open, today's may be ahead, and tomorrow's always is.
  for (const dayOffset of [-1, 0]) {
    const start = istInstant(now, dayOffset, startMinute);
    const end = new Date(start.getTime() + length * MINUTE_MS);
    if (end.getTime() > now.getTime()) return { start, end };
  }
  const start = istInstant(now, 1, startMinute);
  return { start, end: new Date(start.getTime() + length * MINUTE_MS) };
}
