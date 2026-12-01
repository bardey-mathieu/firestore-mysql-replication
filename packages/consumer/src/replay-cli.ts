// Replays replication_errors from a workstation: npm run replay-errors -- [limit]
// Same work as POST /replay-errors, without going through the Cloud Run service.
import { replayErrors, validateMappings } from '@fmr/core';
import { mappings } from '@fmr/core/example';
import { loadConfig } from './config.js';
import { createPool } from './db.js';

validateMappings(mappings);
const pool = createPool(loadConfig());
try {
  // A missing or non-numeric limit falls back to the default batch size (see replayErrors).
  const summary = await replayErrors(pool, mappings, Number(process.argv[2] ?? 100));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await pool.end();
}
