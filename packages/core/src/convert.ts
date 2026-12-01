import { MappingError } from './errors.js';

/**
 * Converters used by the mappings to turn (encoded) Firestore values into MySQL values.
 * Missing values become NULL; values of the wrong type raise a MappingError (permanent),
 * instead of silently writing garbage.
 */
export type SqlValue = string | number | boolean | Date | null;

const isMissing = (v: unknown): v is null | undefined => v === null || v === undefined;

export function str(v: unknown, field = 'value'): string | null {
  if (isMissing(v)) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new MappingError(`${field}: expected a string, got ${describeValue(v)}`);
}

export function int(v: unknown, field = 'value'): number | null {
  if (isMissing(v)) return null;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))) return Number(v);
  throw new MappingError(`${field}: expected an integer, got ${describeValue(v)}`);
}

export function bool(v: unknown, field = 'value'): boolean | null {
  if (isMissing(v)) return null;
  if (typeof v === 'boolean') return v;
  throw new MappingError(`${field}: expected a boolean, got ${describeValue(v)}`);
}

/** Accepts an encoded Firestore Timestamp, an ISO string or epoch milliseconds. */
export function date(v: unknown, field = 'value'): Date | null {
  if (isMissing(v)) return null;
  let d: Date | undefined;
  if (typeof v === 'object' && (v as { __type?: unknown }).__type === 'timestamp') {
    d = new Date(String((v as { value: unknown }).value));
  } else if (typeof v === 'string' || typeof v === 'number') {
    d = new Date(v);
  }
  // Note: Date keeps milliseconds only, which matches the DATETIME(3) columns.
  if (!d || Number.isNaN(d.getTime()))
    throw new MappingError(`${field}: expected a timestamp, got ${describeValue(v)}`);
  return d;
}

/** Stores maps and arrays in a JSON column. */
export function json(v: unknown): string | null {
  if (isMissing(v)) return null;
  return JSON.stringify(v);
}

/** Value restricted to a known list (Firestore has no enum type: the mapping enforces it). */
export function oneOf<T extends string>(allowed: readonly T[]) {
  return (v: unknown, field = 'value'): T | null => {
    const s = str(v, field);
    if (s === null) return null;
    if (!(allowed as readonly string[]).includes(s)) {
      throw new MappingError(`${field}: "${s}" is not one of ${allowed.join(', ')}`);
    }
    return s as T;
  };
}

/** Short, bounded description of a value for error messages. */
function describeValue(v: unknown): string {
  if (Array.isArray(v)) return 'an array';
  const s = JSON.stringify(v);
  return `${typeof v} ${s && s.length > 60 ? `${s.slice(0, 57)}...` : s}`;
}
