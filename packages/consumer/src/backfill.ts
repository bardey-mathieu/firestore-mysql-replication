/**
 * Initial load / resynchronisation of one replicated collection, straight from Firestore.
 *
 *   npm run backfill -- "customers/{customerId}/orders/{orderId}"
 *
 * Uses the Application Default Credentials (gcloud auth application-default login, or
 * GOOGLE_APPLICATION_CREDENTIALS) and the same MySQL variables as the consumer.
 *
 * Each document is applied with its own updateTime as version: the backfill can run while live
 * replication is active. If a live change lands first, it is newer and the backfill row is
 * simply ignored ("stale"); if the backfill lands first, the live change overwrites it.
 *
 * A document that fails permanently (unmappable value...) is parked in replication_errors, as
 * the consumer does, and the scan goes on; a transient failure (database down) stops the run,
 * which can simply be started again.
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  applyEvent,
  encodeDocument,
  isPermanent,
  recordError,
  timestampToMicros,
  validateMappings,
  type ChangeEvent,
  type Outcome,
} from '@fmr/core';
import { mappings } from '@fmr/core/example';
import { loadConfig } from './config.js';
import { createPool } from './db.js';

const pattern = process.argv[2];
const mapping = mappings.find((m) => m.pattern === pattern);
if (!mapping) {
  console.error(
    `usage: npm run backfill -- "<pattern>"\nknown patterns:\n${mappings.map((m) => `  ${m.pattern}`).join('\n')}`,
  );
  process.exit(1);
}
validateMappings(mappings);

/** Documents read per Firestore query. */
const PAGE = 500;
/** Concurrent MySQL writes: stays within the pool size (MYSQL_POOL_SIZE, 5 by default) plus its queue. */
const CONCURRENCY = 8;
// Last literal segment of the pattern: the collection id queried as a collection group.
const collectionId = mapping.pattern.split('/').at(-2)!;
const firestore = getFirestore(initializeApp());
const pool = createPool(loadConfig());
const counts: Partial<Record<Outcome | 'parked', number>> = {};
const count = (key: Outcome | 'parked') => (counts[key] = (counts[key] ?? 0) + 1);

async function applyDoc(doc: QueryDocumentSnapshot) {
  const version = timestampToMicros(doc.updateTime);
  const event: ChangeEvent = {
    // Unique per document version, so that two runs never share an error entry.
    eventId: `backfill:${doc.ref.path}@${version}`,
    path: doc.ref.path,
    op: 'upsert',
    data: encodeDocument(doc.data()),
    version,
  };
  try {
    // Only this mapping: documents of a same-named collection elsewhere come back as "ignored".
    count((await applyEvent(pool, [mapping!], event)).outcome);
  } catch (err) {
    if (!isPermanent(err)) throw err;
    await recordError(pool, { eventId: event.eventId, path: event.path, payload: event, error: err });
    count('parked');
  }
}

try {
  // Collection group + document id order: covers every parent for subcollections, and the
  // cursor (last document) makes the scan proceed page after page.
  let last: QueryDocumentSnapshot | undefined;
  let total = 0;
  for (;;) {
    let query = firestore.collectionGroup(collectionId).orderBy(FieldPath.documentId()).limit(PAGE);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) break;
    for (let i = 0; i < page.docs.length; i += CONCURRENCY) {
      await Promise.all(page.docs.slice(i, i + CONCURRENCY).map(applyDoc));
    }
    total += page.size;
    last = page.docs.at(-1);
    console.log(`${total} documents processed`, counts);
  }
  console.log('backfill done', { total, ...counts });
  if (counts.parked)
    console.log(`${counts.parked} documents parked in replication_errors: fix the cause, then npm run replay-errors`);
} finally {
  // Both clients keep sockets open: close them, or the process never exits.
  await Promise.allSettled([pool.end(), firestore.terminate()]);
}
