/**
 * Conversions from Firestore commit times to event versions (microseconds since the epoch).
 *
 * Kept apart from `event.ts` on purpose: the Firebase trigger only needs these helpers, and
 * importing them must not pull zod (≈750 KB) into the functions bundle.
 */

/** Converts an RFC 3339 timestamp with up to nanosecond precision to microseconds. */
export function isoToMicros(iso: string): number {
  const m = /^(.+T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(iso);
  if (!m) throw new Error(`invalid RFC 3339 timestamp: ${iso}`);
  const [, base, fraction = '', zone] = m;
  // Date.parse() only has millisecond precision: parse the whole seconds, then add the
  // fraction separately, truncated to microseconds.
  const millis = Date.parse(`${base}${zone}`);
  if (Number.isNaN(millis)) throw new Error(`invalid RFC 3339 timestamp: ${iso}`);
  const micros = Number(fraction.padEnd(6, '0').slice(0, 6));
  return millis * 1000 + micros;
}

/** Converts a Firestore Timestamp (seconds + nanoseconds) to microseconds. */
export function timestampToMicros(ts: { seconds: number; nanoseconds: number }): number {
  return ts.seconds * 1_000_000 + Math.floor(ts.nanoseconds / 1000);
}
