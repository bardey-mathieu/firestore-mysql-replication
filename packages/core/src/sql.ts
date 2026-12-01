import type { SqlValue } from './convert.js';
import { MappingError } from './errors.js';
import { IDENTIFIER, type Row } from './mapping.js';

export interface Statement {
  sql: string;
  values: SqlValue[];
}

/** Technical columns managed by this package; a mapping cannot produce them. */
const RESERVED = new Set(['_version', '_deleted', '_synced_at']);

/**
 * Quotes a table or column name. Names come from the mappings (configuration), never from
 * documents, but they are still checked since they are concatenated into SQL. A bad name is a
 * mapping bug: MappingError makes the event permanent (parked, replayed once the mapping is
 * fixed) instead of retried forever by Pub/Sub.
 */
function q(name: string): string {
  if (!IDENTIFIER.test(name)) throw new MappingError(`invalid SQL identifier: ${name}`);
  return `\`${name}\``;
}

/**
 * Builds a versioned write: insert the row, or update it only if the incoming version is newer.
 *
 * MySQL evaluates the assignments of ON DUPLICATE KEY UPDATE from left to right, and each one
 * sees the values already assigned. `_version` is therefore updated LAST, so every IF() before it
 * compares against the version currently stored. A duplicate or out-of-order event changes
 * nothing (affected rows = 0). Requires MySQL 8.0.19+ for the `AS new` row alias.
 */
function buildVersionedWrite(table: string, key: Row, columns: Row, version: number, deleted: 0 | 1): Statement {
  const keyCols = Object.keys(key);
  const dataCols = Object.keys(columns).filter((c) => !keyCols.includes(c));
  for (const c of [...keyCols, ...dataCols]) {
    if (RESERVED.has(c)) throw new MappingError(`column ${c} is reserved for replication`);
  }
  const cols = [...keyCols, ...dataCols];
  const t = q(table);
  const newer = `new.\`_version\` > ${t}.\`_version\``;
  const assignments = [
    // Key columns are never updated: they identify the row.
    ...dataCols.map((c) => `${q(c)} = IF(${newer}, new.${q(c)}, ${t}.${q(c)})`),
    `\`_deleted\` = IF(${newer}, ${deleted}, ${t}.\`_deleted\`)`,
    // Must stay last, see above.
    `\`_version\` = GREATEST(${t}.\`_version\`, new.\`_version\`)`,
  ];
  return {
    sql:
      `INSERT INTO ${t} (${[...cols.map(q), '`_version`', '`_deleted`'].join(', ')}) ` +
      `VALUES (${cols.map(() => '?').join(', ')}, ?, ${deleted}) AS new ` +
      `ON DUPLICATE KEY UPDATE ${assignments.join(', ')}`,
    values: [...keyCols.map((c) => key[c] ?? null), ...dataCols.map((c) => columns[c] ?? null), version],
  };
}

/** Versioned upsert of a document (create or update). */
export function buildUpsert(table: string, key: Row, columns: Row, version: number): Statement {
  return buildVersionedWrite(table, key, columns, version, 0);
}

/**
 * Versioned delete as a tombstone: the row is flagged `_deleted = 1`, its data columns are reset
 * (to the values the mapping produces for an empty document, NULL in practice) and it keeps the
 * delete version, so a late upsert (older version) cannot resurrect it.
 *
 * Resetting the data matters: without it, a delete delivered after the create would keep the
 * data while a delete delivered before it would not, and the final state would depend on the
 * delivery order. It also means a document deleted in Firestore leaves no personal data behind.
 */
export function buildTombstone(table: string, key: Row, emptyColumns: Row, version: number): Statement {
  return buildVersionedWrite(table, key, emptyColumns, version, 1);
}
