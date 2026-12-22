// @ts-check
import {
  filterOmegaDurableTaskJournalRecords,
  mergeOmegaDurableTaskJournalRecord,
  normalizeOmegaDurableTaskJournalRecord
} from "@future-agi/omega-core";

/**
 * Omega's durable tool journal on PostgreSQL. Omega 1.4.2 builds a journal for in-memory, file and
 * SQLite stores only, so this class implements its public OmegaDurableTaskJournalStore interface
 * (save, get, list) on the omega_tool_journal table. The merge rules (legal status changes, identity
 * conflicts) are Omega's own: mergeOmegaDurableTaskJournalRecord decides what a save may do.
 */

/**
 * @typedef {import("@future-agi/omega-core").OmegaDurableTaskJournalRecord} JournalRecord
 * @typedef {import("@future-agi/omega-core").OmegaDurableTaskJournalRecordInput} JournalRecordInput
 * @typedef {import("@future-agi/omega-core").OmegaDurableTaskJournalFilter} JournalFilter
 * @typedef {Pick<import("pg").Pool, "query"|"connect">} JournalPool
 */

export class PostgresToolJournalStore {
  /** @param {JournalPool} pool */
  constructor(pool) {
    this.pool = pool;
  }

  /**
   * @param {string} idempotencyKey
   * @returns {Promise<JournalRecord|undefined>}
   */
  async get(idempotencyKey) {
    const { rows } = await this.pool.query("SELECT record FROM omega_tool_journal WHERE idempotency_key = $1", [idempotencyKey]);
    return rows[0]?.record;
  }

  /**
   * @param {JournalFilter} [filter]
   * @returns {Promise<JournalRecord[]>}
   */
  async list(filter = {}) {
    const { rows } = await this.pool.query(
      "SELECT record FROM omega_tool_journal WHERE ($1::text IS NULL OR task_id = $1) ORDER BY record->>'createdAt', idempotency_key",
      [filter.taskId ?? null]
    );
    return filterOmegaDurableTaskJournalRecords(rows.map((row) => row.record), filter);
  }

  /**
   * Saves under the record's idempotency key. The read, the merge and the write happen under one
   * per-key lock, so two workers cannot both move a record from the same state.
   * @param {JournalRecordInput|JournalRecord} input
   * @returns {Promise<JournalRecord>}
   */
  async save(input) {
    const next = normalizeOmegaDurableTaskJournalRecord(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`omega:tool-journal:${next.idempotencyKey}`]);
      const { rows } = await client.query("SELECT record FROM omega_tool_journal WHERE idempotency_key = $1", [next.idempotencyKey]);
      const merged = mergeOmegaDurableTaskJournalRecord(rows[0]?.record, next);
      await client.query(
        `INSERT INTO omega_tool_journal (idempotency_key, task_id, record, updated_at) VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (idempotency_key) DO UPDATE SET record = EXCLUDED.record, updated_at = now()`,
        [merged.idempotencyKey, merged.taskId, JSON.stringify(merged)]
      );
      await client.query("COMMIT");
      return merged;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
