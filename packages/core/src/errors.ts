/**
 * Permanent failures: retrying the same event cannot succeed (invalid payload, value that cannot
 * be mapped, schema mismatch). The consumer acknowledges the message, stores the event in
 * `replication_errors` and moves on; the event is replayed once the cause is fixed.
 *
 * Every other failure is treated as transient (lost connection, deadlock, timeout...): the
 * consumer answers 5xx and Pub/Sub redelivers with exponential backoff, then to the
 * dead-letter topic after the configured number of attempts.
 */
export class PermanentError extends Error {
  override name = 'PermanentError';
}

/** A document value does not match what the mapping expects. */
export class MappingError extends PermanentError {
  override name = 'MappingError';
}

// MySQL errors that will fail again on retry: the data or the schema has to change first.
const PERMANENT_MYSQL_CODES = new Set([
  'ER_BAD_FIELD_ERROR', // 1054 unknown column
  'ER_NO_SUCH_TABLE', // 1146
  'ER_BAD_NULL_ERROR', // 1048
  'ER_DATA_TOO_LONG', // 1406
  'ER_TRUNCATED_WRONG_VALUE', // 1292
  'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', // 1366
  'ER_WARN_DATA_OUT_OF_RANGE', // 1264
  'ER_INVALID_JSON_TEXT', // 3140
  'ER_PARSE_ERROR', // 1064
  'ER_NO_DEFAULT_FOR_FIELD', // 1364
]);

export function isPermanent(err: unknown): boolean {
  if (err instanceof PermanentError) return true;
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === 'string' && PERMANENT_MYSQL_CODES.has(code);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
