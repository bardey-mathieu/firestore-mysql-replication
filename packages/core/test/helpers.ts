import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { enforceStrictMode } from '../src/index.js';

export const MYSQL_URL = process.env.MYSQL_URL ?? 'mysql://repl:repl@127.0.0.1:3306/replication_test';

/**
 * Same flags and SQL mode as the consumer pool (see packages/consumer/src/db.ts).
 * `allowPublicKeyRetrieval`: MySQL 8 authenticates with caching_sha2_password, which needs the
 * server's RSA key on a plain TCP connection. Acceptable for a throwaway test database only; in
 * production use TLS or the Cloud SQL Unix socket.
 * `multipleStatements`: only to load schema/001_init.sql in one call.
 */
export function testPool(connectionLimit = 5) {
  return enforceStrictMode(
    mysql.createPool({
      uri: MYSQL_URL,
      connectionLimit,
      flags: ['-FOUND_ROWS'],
      timezone: 'Z',
      multipleStatements: true,
      allowPublicKeyRetrieval: true,
    }),
  );
}

/** Drops and recreates the example tables: every test starts from an empty schema. */
export async function resetSchema(pool: mysql.Pool) {
  const schema = readFileSync(fileURLToPath(new URL('../../../schema/001_init.sql', import.meta.url)), 'utf8');
  await pool.query('DROP TABLE IF EXISTS customers, orders, replication_errors');
  await pool.query(schema);
}
