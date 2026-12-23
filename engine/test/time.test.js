// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatIst } from "../src/shared/time.js";

describe("shared/time", () => {
  it("formats date into exact IST time string with normalized spaces", () => {
    // 2026-12-17T18:35:00.000Z -> 12:05 AM IST (UTC + 5:30)
    const d1 = new Date("2026-12-17T18:35:00.000Z");
    assert.equal(formatIst(d1), "12:05 AM");

    // 2026-12-17T17:35:00.000Z -> 11:05 PM IST
    const d2 = new Date("2026-12-17T17:35:00.000Z");
    assert.equal(formatIst(d2), "11:05 PM");

    // Midday case: 2026-12-17T06:30:00.000Z -> 12:00 PM IST
    const d3 = new Date("2026-12-17T06:30:00.000Z");
    assert.equal(formatIst(d3), "12:00 PM");
  });
});
