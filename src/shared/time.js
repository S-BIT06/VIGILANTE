// @ts-check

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
