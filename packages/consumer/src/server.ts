// Entry point of the Cloud Run service (bundled into dist/server.mjs by `npm run build:consumer`).
import { validateMappings } from '@fmr/core';
import { mappings } from '@fmr/core/example';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { log } from './logger.js';

// Fail fast at startup on a bad configuration or mapping, rather than on the first event.
const config = loadConfig();
validateMappings(mappings);
const pool = createPool(config);
const server = createApp({ db: pool, mappings }).listen(config.PORT, () => {
  log.info('consumer listening', { port: config.PORT, poolSize: config.MYSQL_POOL_SIZE });
});

/**
 * Cloud Run sends SIGTERM and kills the instance 10 s later: stop accepting requests, let the
 * ones in flight finish, then close the pool cleanly. The timer is a safety net in case a
 * request hangs; whatever it cuts short is not acknowledged and Pub/Sub redelivers it.
 */
function shutdown(signal: string) {
  log.info(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 8_000).unref();
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
