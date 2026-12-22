// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadDatabaseUrl } from "../src/shared/config.js";
import {
  claimTask,
  createJob,
  fencedUpdate,
  getControlBeat,
  heartbeat,
  isTakeover,
  recordOutage,
  setControlBeat,
  startJob
} from "../src/shared/db.js";
import { formatDuration, longestUnattendedStretch, parseOutages, toMinutes, totalDowntimeSeconds } from "../src/control/outages.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

const T0 = new Date("2026-12-20T17:30:00Z");
const HOUR = 3_600_000;

/** @param {number} ms @returns {Date} */
function at(ms) {
  return new Date(T0.getTime() + ms);
}

/** @param {number} fromMs @param {number} toMs @returns {{ kind: string, detail: Record<string, any> }} */
function outage(fromMs, toMs) {
  return { kind: "outage", detail: { from: at(fromMs).toISOString(), to: at(toMs).toISOString(), seconds: (toMs - fromMs) / 1000 } };
}

describe("control/outages parseOutages", () => {
  it("reads outage events, oldest start first, and ignores other kinds and broken details", () => {
    const events = [
      outage(5 * HOUR, 5 * HOUR + 600_000),
      { kind: "pause", detail: { from: at(0).toISOString(), to: at(HOUR).toISOString() } },
      outage(HOUR, HOUR + 300_000),
      { kind: "outage", detail: { from: "not a time", to: at(HOUR).toISOString() } },
      { kind: "outage", detail: { from: at(HOUR).toISOString() } },
      { kind: "outage", detail: { from: at(2 * HOUR).toISOString(), to: at(2 * HOUR).toISOString() } },
      { kind: "outage", detail: { from: at(3 * HOUR).toISOString(), to: at(2 * HOUR).toISOString() } },
      { kind: "outage", detail: { from: { not: "a time" }, to: true } },
      { kind: "outage", detail: null },
      { kind: "outage" }
    ];
    const outages = parseOutages(events);
    assert.deepEqual(outages.map((o) => [o.from.toISOString(), o.seconds]), [
      [at(HOUR).toISOString(), 300],
      [at(5 * HOUR).toISOString(), 600]
    ]);
  });

  it("accepts times given as dates or numbers", () => {
    const [one] = parseOutages([{ kind: "outage", detail: { from: at(0), to: at(60_000).getTime() } }]);
    assert.equal(one.seconds, 60);
  });
});

describe("control/outages totals and durations", () => {
  it("adds up downtime and counts overlapping outages once", () => {
    assert.equal(totalDowntimeSeconds([]), 0);
    assert.equal(totalDowntimeSeconds(parseOutages([outage(0, 600_000), outage(HOUR, HOUR + 300_000)])), 900);
    assert.equal(totalDowntimeSeconds(parseOutages([outage(0, 600_000), outage(300_000, 900_000), outage(60_000, 120_000)])), 900);
  });

  it("formats minutes and durations", () => {
    assert.equal(toMinutes(90), 1.5);
    assert.equal(toMinutes(0), 0);
    assert.equal(formatDuration(0), "0 min");
    assert.equal(formatDuration(45 * 60), "45 min");
    assert.equal(formatDuration(7 * 3600 + 12 * 60), "7 h 12 min");
    assert.equal(formatDuration(3600), "1 h 0 min");
  });
});

describe("control/outages longestUnattendedStretch", () => {
  const start = at(0);
  const end = at(8 * HOUR);

  it("is the whole run when there was no outage", () => {
    assert.deepEqual(longestUnattendedStretch(start, end, []), { from: start, to: end, seconds: 8 * 3600 });
  });

  it("picks the longest span between outages", () => {
    const outages = parseOutages([outage(2 * HOUR, 2 * HOUR + 600_000), outage(3 * HOUR, 3 * HOUR + 600_000)]);
    const stretch = longestUnattendedStretch(start, end, outages);
    // 0 to 2 h is 7200 s; 2 h 10 min to 3 h is 3000 s; 3 h 10 min to 8 h is 17400 s.
    assert.equal(stretch.seconds, 17_400);
    assert.equal(stretch.from.toISOString(), at(3 * HOUR + 600_000).toISOString());
    assert.equal(stretch.to.toISOString(), end.toISOString());
  });

  it("counts the span before the first outage, and merges overlapping outages", () => {
    const outages = parseOutages([outage(6 * HOUR, 6 * HOUR + 900_000), outage(6 * HOUR + 300_000, 7 * HOUR), outage(7 * HOUR + 1000, 7 * HOUR + 2000)]);
    const stretch = longestUnattendedStretch(start, end, outages);
    assert.equal(stretch.seconds, 6 * 3600);
    assert.equal(stretch.from.toISOString(), start.toISOString());
    assert.equal(stretch.to.toISOString(), at(6 * HOUR).toISOString());
  });

  it("clips outages to the run: one before the start or crossing the end", () => {
    const early = parseOutages([outage(-2 * HOUR, -HOUR), outage(-30 * 60_000, 30 * 60_000), outage(7 * HOUR, 9 * HOUR), outage(10 * HOUR, 11 * HOUR)]);
    const stretch = longestUnattendedStretch(start, end, early);
    assert.equal(stretch.seconds, 6.5 * 3600);
    assert.equal(stretch.from.toISOString(), at(30 * 60_000).toISOString());
    assert.equal(stretch.to.toISOString(), at(7 * HOUR).toISOString());
  });

  it("is zero when the outages cover the run, or the run is empty", () => {
    assert.equal(longestUnattendedStretch(start, end, parseOutages([outage(-HOUR, 9 * HOUR)])).seconds, 0);
    assert.equal(longestUnattendedStretch(start, start, []).seconds, 0);
    assert.equal(longestUnattendedStretch(end, start, []).seconds, 0);
  });
});

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: outage database tests need a real PostgreSQL";

describe("shared/db control beat and outage events", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "outages_test");
  });

  after(async () => {
    await db.drop();
  });

  beforeEach(async () => {
    await db.pool.query("TRUNCATE jobs, workers, events, tasks, task_issues, plan_runs, control_beat RESTART IDENTITY CASCADE");
  });

  /** @returns {Promise<string>} A running job. */
  async function runningJob() {
    const job = await createJob(db.pool, { repo: "bot/async", windowStart: new Date(Date.now() - HOUR), windowEnd: new Date(Date.now() + 8 * HOUR), budgetUsd: 5, answers: {} });
    await startJob(db.pool, job.id);
    return job.id;
  }

  it("keeps one beat row: null at first, then the last value written", async () => {
    assert.equal(await getControlBeat(db.pool), null);
    await setControlBeat(db.pool, at(0));
    await setControlBeat(db.pool, at(60_000));
    assert.equal((await getControlBeat(db.pool))?.toISOString(), at(60_000).toISOString());
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM control_beat")).rows[0].n, 1);
    await assert.rejects(db.pool.query("INSERT INTO control_beat (id, beat_at) VALUES (false, now())"));
  });

  it("records an outage once per start, and a different start again", async () => {
    const id = await runningJob();
    assert.equal(await recordOutage(db.pool, { jobId: id, from: at(0), to: at(600_000), seconds: 600 }), true);
    assert.equal(await recordOutage(db.pool, { jobId: id, from: at(0), to: at(700_000), seconds: 700 }), false);
    assert.equal(await recordOutage(db.pool, { jobId: id, from: at(HOUR), to: at(HOUR + 300_000), seconds: 300 }), true);
    const other = await runningJob();
    assert.equal(await recordOutage(db.pool, { jobId: other, from: at(0), to: at(600_000), seconds: 600 }), true, "another job has its own record");
    const rows = (await db.pool.query("SELECT worker, detail FROM events WHERE job_id = $1 AND kind = 'outage' ORDER BY id", [id])).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].worker, "control");
    assert.deepEqual(rows[0].detail, { from: at(0).toISOString(), to: at(600_000).toISOString(), seconds: 600 });
  });

  it("lets another worker claim a task whose owner vanished during an outage, and takes over from the last pushed step", async () => {
    const jobId = await runningJob();
    const { rows } = await db.pool.query("INSERT INTO tasks (job_id, file) VALUES ($1, 'lib/a.js') RETURNING id", [jobId]);
    const taskId = rows[0].id;

    // worker-a claims the task with a 45 s lease, pushes its fix and then the whole machine goes away.
    const first = await claimTask(db.pool, { jobId, workerId: "worker-a", leaseSeconds: 45 });
    assert.ok(first);
    assert.equal(await fencedUpdate(db.pool, { taskId, ticket: first.ticket ?? "", fields: { step: "pushed", branch: "fix/a", commit: "abc123" } }), true);
    assert.equal(await heartbeat(db.pool, { taskId, ticket: first.ticket ?? "", workerId: "worker-a", leaseSeconds: 45 }), true);
    assert.equal(await claimTask(db.pool, { jobId, workerId: "worker-b", leaseSeconds: 45 }), null, "the lease is alive before the outage");

    // Ten minutes pass with no heartbeat: the lease ran out during the outage, nobody renewed it.
    await db.pool.query("UPDATE tasks SET alive_until = alive_until - interval '10 minutes' WHERE id = $1", [taskId]);

    const second = await claimTask(db.pool, { jobId, workerId: "worker-b", leaseSeconds: 45 });
    assert.ok(second, "the task is claimable again");
    assert.equal(second.id, taskId);
    assert.equal(second.owner, "worker-b");
    assert.equal(second.step, "pushed", "the step the dead worker reached is kept");
    assert.equal(second.commit, "abc123");
    assert.equal(isTakeover(second), true);
    assert.equal(second.claims, 2);
    assert.ok(BigInt(second.ticket ?? 0) > BigInt(first.ticket ?? 0), "a newer ticket");

    // The first worker, when the machine comes back, is fenced.
    assert.equal(await fencedUpdate(db.pool, { taskId, ticket: first.ticket ?? "", fields: { step: "verifying" } }), false);
    assert.equal(await heartbeat(db.pool, { taskId, ticket: first.ticket ?? "", workerId: "worker-a", leaseSeconds: 45 }), false);
  });
});
