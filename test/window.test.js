// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WINDOW, nextWindow, parseWindow } from "../src/control/window.js";

/**
 * @param {string} window
 * @param {string} now
 * @returns {[string, string]} Start and end as UTC text.
 */
function windowAt(window, now) {
  const { start, end } = nextWindow(parseWindow(window), new Date(now));
  return [start.toISOString(), end.toISOString()];
}

describe("control/window parseWindow", () => {
  it("reads HH:MM-HH:MM as minutes after midnight", () => {
    assert.deepEqual(parseWindow(DEFAULT_WINDOW), { startMinute: 23 * 60, endMinute: 7 * 60 });
    assert.deepEqual(parseWindow("00:30-23:59"), { startMinute: 30, endMinute: 23 * 60 + 59 });
  });

  it("rejects text that is not a window, a time that does not exist, and an empty window", () => {
    for (const text of ["", "23-07", "23:00", "24:00-07:00", "23:60-07:00", "23:00-7:00", "09:00-09:00", "a:b-c:d"]) {
      assert.throws(() => parseWindow(text), /Invalid window/, text);
    }
  });
});

describe("control/window nextWindow", () => {
  it("picks tonight's window when it is still ahead (IST is UTC+05:30)", () => {
    assert.deepEqual(windowAt("23:00-07:00", "2026-12-20T10:00:00Z"), ["2026-12-20T17:30:00.000Z", "2026-12-21T01:30:00.000Z"]);
  });

  it("keeps the open window before and after midnight IST", () => {
    const expected = ["2026-12-20T17:30:00.000Z", "2026-12-21T01:30:00.000Z"];
    assert.deepEqual(windowAt("23:00-07:00", "2026-12-20T18:00:00Z"), expected);
    assert.deepEqual(windowAt("23:00-07:00", "2026-12-20T20:00:00Z"), expected);
  });

  it("moves to the next night once the window has ended", () => {
    assert.deepEqual(windowAt("23:00-07:00", "2026-12-21T02:00:00Z"), ["2026-12-21T17:30:00.000Z", "2026-12-22T01:30:00.000Z"]);
    assert.deepEqual(windowAt("23:00-07:00", "2026-12-21T01:30:00Z"), ["2026-12-21T17:30:00.000Z", "2026-12-22T01:30:00.000Z"]);
  });

  it("handles a window inside one IST day", () => {
    assert.deepEqual(windowAt("09:00-17:00", "2026-12-20T04:00:00Z"), ["2026-12-20T03:30:00.000Z", "2026-12-20T11:30:00.000Z"]);
    assert.deepEqual(windowAt("09:00-17:00", "2026-12-20T12:00:00Z"), ["2026-12-21T03:30:00.000Z", "2026-12-21T11:30:00.000Z"]);
  });

  it("uses the IST calendar day, not the UTC one, near midnight", () => {
    // 2026-12-20T19:00Z is 00:30 IST on the 21st; the 09:00 window of that IST day is still ahead.
    assert.deepEqual(windowAt("09:00-17:00", "2026-12-20T19:00:00Z"), ["2026-12-21T03:30:00.000Z", "2026-12-21T11:30:00.000Z"]);
  });
});
