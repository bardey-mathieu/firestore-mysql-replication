import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ZodError } from 'zod';
import type { Executor } from './db.js';
import { applyEvent, type Outcome } from './apply.js';
import { changeEventSchema } from './event.js';
import { errorMessage, isPermanent } from './errors.js';
import type { TableMapping } from './mapping.js';

/** `replication_errors.error` is a TEXT column; long messages (zod issues...) are cut. */
const MAX_ERROR_LENGTH = 4000;

/**
 * Stores an event that failed permanently. Keyed by event id: the same event failing again
 * increments `attempts`, reopens the entry and refreshes its payload and error, so a replay
 * always works on the latest copy that was received.
 */
export async function recordError(
  db: Executor,
  entry: {
    eventId: string;
    path?: string | undefined;
    payload?: unknown;
    rawPayload?: string | undefined;
    error: unknown;
  },
): Promise<void> {
  await db.execute<ResultSetHeader>(
    `INSERT INTO replication_errors (event_id, path, payload, raw_payload, error)
     VALUES (?, ?, ?, ?, ?) AS new
     ON DUPLICATE KEY UPDATE attempts = replication_errors.attempts + 1,
       path = new.path, payload = new.payload, raw_payload = new.raw_payload, error = new.error,
       last_seen = CURRENT_TIMESTAMP(3), resolved_at = NULL`,
    [
      entry.eventId,
      entry.path ?? null,
      entry.payload === undefined ? null : JSON.stringify(entry.payload),
      entry.rawPayload ?? null,
      errorMessage(entry.error).slice(0, MAX_ERROR_LENGTH),
    ],
  );
}

export interface ReplaySummary {
  replayed: number;
  resolved: number;
  failed: number;
  outcomes: Partial<Record<Outcome, number>>;
}

interface ErrorRow extends RowDataPacket {
  id: number;
  event_id: string;
  payload: unknown;
}

/**
 * Replays the open errors (oldest first). Safe at any time, even while live events keep flowing:
 * versions guarantee an old event never overwrites a newer state. Transient failures stop the
 * run (the database is probably unavailable); permanent ones stay open with a new attempt count.
 *
 * Entries without a parsed payload (message that was not JSON at all) cannot be replayed: they
 * stay open until someone resolves them by hand.
 */
export async function replayErrors(
  db: Executor,
  mappings: readonly TableMapping[],
  limit = 100,
): Promise<ReplaySummary> {
  // Clamped to 1..1000; anything that is not a number (CLI argument, query string) falls back to 100.
  const batch = Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.floor(limit))) : 100;
  const [rows] = await db.execute<ErrorRow[]>(
    `SELECT id, event_id, payload FROM replication_errors
     WHERE resolved_at IS NULL AND payload IS NOT NULL ORDER BY id LIMIT ?`,
    [batch],
  );
  const summary: ReplaySummary = { replayed: 0, resolved: 0, failed: 0, outcomes: {} };
  for (const row of rows) {
    summary.replayed++;
    try {
      // mysql2 already parses JSON columns; the string case covers drivers or settings that don't.
      const payload: unknown = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
      const event = changeEventSchema.parse(payload);
      const { outcome } = await applyEvent(db, mappings, event);
      summary.outcomes[outcome] = (summary.outcomes[outcome] ?? 0) + 1;
      await db.execute<ResultSetHeader>(
        'UPDATE replication_errors SET resolved_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [row.id],
      );
      summary.resolved++;
    } catch (err) {
      // An invalid stored payload is as permanent as a mapping error: keep the entry open.
      const permanent = isPermanent(err) || err instanceof ZodError || err instanceof SyntaxError;
      if (!permanent) throw err;
      summary.failed++;
      await db.execute<ResultSetHeader>(
        'UPDATE replication_errors SET attempts = attempts + 1, error = ?, last_seen = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [errorMessage(err).slice(0, MAX_ERROR_LENGTH), row.id],
      );
    }
  }
  return summary;
}
