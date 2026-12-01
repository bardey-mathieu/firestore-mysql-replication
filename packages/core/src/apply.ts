import type { ResultSetHeader } from 'mysql2/promise';
import type { ChangeEvent } from './event.js';
import type { Executor } from './db.js';
import { resolveMapping, type TableMapping } from './mapping.js';
import { buildTombstone, buildUpsert } from './sql.js';

export type Outcome =
  /** Row created (first time this document is seen). */
  | 'inserted'
  /** Existing row updated with a newer version. */
  | 'updated'
  /** Duplicate or out-of-order event: the stored version is the same or newer. Nothing changed. */
  | 'stale'
  /** No mapping for this path: the collection is not replicated. */
  | 'ignored';

export interface ApplyResult {
  outcome: Outcome;
  table?: string;
}

/**
 * Applies one change event. Idempotent and order-independent: applying the same set of events
 * in any order, any number of times, leaves the table in the same state.
 *
 * The pool must be created without the FOUND_ROWS flag (see the consumer's db.ts), otherwise
 * MySQL reports a no-op ON DUPLICATE KEY UPDATE as 1 affected row instead of 0.
 */
export async function applyEvent(
  db: Executor,
  mappings: readonly TableMapping[],
  event: ChangeEvent,
): Promise<ApplyResult> {
  const resolved = resolveMapping(mappings, event.path);
  if (!resolved) return { outcome: 'ignored' };
  const { mapping, params } = resolved;

  // key() and columns() may throw a MappingError (permanent): it propagates to the caller,
  // which parks the event in replication_errors.
  const key = mapping.key(params);
  const statement =
    event.op === 'delete' || event.data === null
      ? buildTombstone(mapping.table, key, mapping.columns({}, params), event.version)
      : buildUpsert(mapping.table, key, mapping.columns(event.data, params), event.version);

  const [result] = await db.execute<ResultSetHeader>(statement.sql, statement.values);
  // ON DUPLICATE KEY UPDATE: 1 = inserted, 2 = existing row changed, 0 = existing row unchanged.
  const outcome: Outcome = result.affectedRows === 1 ? 'inserted' : result.affectedRows === 2 ? 'updated' : 'stale';
  return { outcome, table: mapping.table };
}
