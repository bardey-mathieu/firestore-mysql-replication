import type { PoolConnection as CallbackConnection } from 'mysql2';
import type { Pool } from 'mysql2/promise';

/**
 * The subset of a mysql2 pool used by this package. `pool.execute()` borrows a connection and
 * always gives it back, even when the query throws: no manual getConnection()/release() pairs,
 * which is where connection leaks (and pool exhaustion under load) usually come from.
 */
export type Executor = Pick<Pool, 'execute'>;

/**
 * SQL mode forced on every connection, whatever the server default.
 *
 * Without strict mode MySQL silently truncates or coerces bad values ('EUROS' stored as 'EUR'
 * in a CHAR(3), 'abc' as 0 in an INT...) and only raises a warning: the event would be reported
 * as applied with corrupted data. In strict mode the same write fails with a permanent error
 * (ER_DATA_TOO_LONG...), so the event is parked in replication_errors and can be replayed.
 */
export const STRICT_SQL_MODE =
  'STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

/**
 * Applies STRICT_SQL_MODE to each new connection of the pool. mysql2 runs the commands of a
 * connection in order, so the SET always completes before the first query that borrows it.
 * If it fails, the connection is destroyed: the query queued behind it fails as a lost
 * connection (transient), and the pool opens a new one on the next attempt.
 */
export function enforceStrictMode(pool: Pool): Pool {
  pool.on('connection', (connection) => {
    // The promise pool forwards the event of the underlying pool unchanged: the argument is the
    // callback-style connection, although mysql2's promise typings declare the promise one.
    const conn = connection as unknown as CallbackConnection;
    conn.query(`SET SESSION sql_mode = '${STRICT_SQL_MODE}'`, (err) => {
      if (err) conn.destroy();
    });
  });
  return pool;
}
