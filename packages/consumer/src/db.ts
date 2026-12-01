import mysql from 'mysql2/promise';
import { enforceStrictMode } from '@fmr/core';
import type { Config } from './config.js';

/**
 * MySQL pool shared by the HTTP service and the CLIs. Every setting below is load-bearing:
 * see the comments before changing one.
 */
export function createPool(config: Config): mysql.Pool {
  const base: mysql.PoolOptions = {
    connectionLimit: config.MYSQL_POOL_SIZE,
    // Wait for a free connection instead of failing; the bounded queue turns a saturated pool into
    // a 5xx (retried by Pub/Sub) rather than unbounded memory growth.
    waitForConnections: true,
    queueLimit: 100,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    // Without FOUND_ROWS, a no-op ON DUPLICATE KEY UPDATE reports 0 affected rows, which is how
    // applyEvent() detects duplicate / out-of-order events.
    flags: ['-FOUND_ROWS'],
    // DATETIME columns are written and read as UTC, whatever the server time zone.
    timezone: 'Z',
    // BIGINT values (`_version`) come back as numbers while they are safe integers.
    supportBigNumbers: true,
  };
  let options: mysql.PoolOptions;
  if (config.MYSQL_URL) {
    options = { ...base, uri: config.MYSQL_URL };
  } else {
    options = { ...base, port: config.MYSQL_PORT };
    if (config.MYSQL_USER) options.user = config.MYSQL_USER;
    if (config.MYSQL_PASSWORD) options.password = config.MYSQL_PASSWORD;
    if (config.MYSQL_DATABASE) options.database = config.MYSQL_DATABASE;
    // On Cloud Run, Cloud SQL is reached through a Unix socket (no TLS or IP allow-list needed).
    if (config.MYSQL_SOCKET_PATH) options.socketPath = config.MYSQL_SOCKET_PATH;
    else if (config.MYSQL_HOST) options.host = config.MYSQL_HOST;
  }
  // Strict SQL mode: a value that does not fit fails (and is parked) instead of being truncated.
  return enforceStrictMode(mysql.createPool(options));
}
