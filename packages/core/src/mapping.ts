import type { SqlValue } from './convert.js';

export type Row = Record<string, SqlValue>;
export type Params = Record<string, string>;

/**
 * Declares how the documents matching a path pattern are stored in a table.
 *
 *  - `pattern`: Firestore document path with placeholders, e.g. `customers/{customerId}/orders/{orderId}`;
 *  - `key`:     primary-key columns, built from the path only (also used for deletes, which have no data);
 *  - `columns`: data columns, built from the document. It is also called with an empty document
 *               to build a tombstone, so it must not throw on missing fields (the converters
 *               return NULL for them).
 */
export interface TableMapping {
  pattern: string;
  table: string;
  key: (params: Params) => Row;
  columns: (data: Record<string, unknown>, params: Params) => Row;
}

/** Returns the placeholders of `pattern` filled from `path`, or null if the path does not match. */
export function matchPath(pattern: string, path: string): Params | null {
  const p = pattern.split('/');
  const s = path.split('/');
  if (p.length !== s.length) return null;
  const params: Params = {};
  for (let i = 0; i < p.length; i++) {
    const pi = p[i]!;
    const si = s[i]!;
    const placeholder = /^\{(\w+)\}$/.exec(pi);
    if (placeholder) params[placeholder[1]!] = si;
    else if (pi !== si) return null;
  }
  return params;
}

/** First mapping whose pattern matches `path` (declaration order), with its placeholders. */
export function resolveMapping(
  mappings: readonly TableMapping[],
  path: string,
): { mapping: TableMapping; params: Params } | null {
  for (const mapping of mappings) {
    const params = matchPath(mapping.pattern, path);
    if (params) return { mapping, params };
  }
  return null;
}

/** Unquoted MySQL identifier, at most 64 characters. */
export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * Mappings are configuration, but table names end up in SQL: validate what can be checked at
 * startup. Column names are only known once `key()` / `columns()` run, so they are checked when
 * each statement is built (see sql.ts).
 */
export function validateMappings(mappings: readonly TableMapping[]): void {
  const seen = new Set<string>();
  for (const m of mappings) {
    if (!IDENTIFIER.test(m.table)) throw new Error(`invalid table name: ${m.table}`);
    if (seen.has(m.pattern)) throw new Error(`duplicate pattern: ${m.pattern}`);
    seen.add(m.pattern);
    if (m.pattern.split('/').length % 2 !== 0) throw new Error(`pattern must target documents: ${m.pattern}`);
  }
}
