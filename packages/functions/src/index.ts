import { PubSub, type Topic } from '@google-cloud/pubsub';
import { defineString } from 'firebase-functions/params';
import { onDocumentWritten, type DocumentOptions } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { buildChangeEvent } from './build-event.js';

/**
 * One trigger per replicated collection (Firebase needs static exports). The trigger does as
 * little as possible: serialize the change and publish it. All the logic (mapping, versions,
 * errors) lives in the consumer, which can be redeployed without touching Firestore.
 *
 * `retry: true`: if publishing fails, Functions retries the trigger. Safe because the consumer
 * is idempotent; the event keeps the same id and version.
 *
 * `@fmr/core` (imported by build-event.ts) is bundled into lib/index.js by esbuild and must NOT
 * be added to this package's dependencies: Cloud Build installs them from the public npm
 * registry, outside the workspace (see "Repository layout" in the README).
 */

/**
 * Deployment parameters. The Firebase CLI resolves them at deploy time from
 * packages/functions/.env, then .env.<projectId> or .env.<alias> (one file per environment);
 * a missing value is prompted for interactively, and fails the deployment in CI.
 *
 * Options such as `region` take the parameter itself (resolved into the deployment manifest);
 * runtime code reads it with `.value()`, only inside a handler, never at module load.
 */
const topicName = defineString('REPLICATION_TOPIC', {
  default: 'firestore-changes',
  description: 'Pub/Sub topic the triggers publish to (the consumer subscription reads it).',
});
// No default on purpose: a wrong region would deploy the triggers far from the Firestore
// database (extra latency on every write) or fail with an unclear error.
const region = defineString('FUNCTIONS_REGION', {
  description: 'Region of the triggers; use the location of the Firestore database (e.g. europe-west1).',
});

/**
 * Created lazily, on the first invocation, and reused by every invocation of the instance.
 * `pubsub.topic()` returns a new Topic, with its own publisher and batch, on each call: caching
 * it is what lets concurrent invocations share batches and connections.
 */
let topic: Topic | undefined;
const getTopic = () =>
  (topic ??= new PubSub().topic(topicName.value(), {
    // Short window: each invocation waits for its own message to be sent.
    batching: { maxMessages: 100, maxMilliseconds: 20 },
  }));

function replicate(document: string) {
  const options: DocumentOptions<string> = { document, region, retry: true };
  return onDocumentWritten(options, async (event) => {
    const after = event.data?.after;
    const change = buildChangeEvent({
      id: event.id,
      time: event.time,
      // After a delete, `after` still carries the reference; the fallbacks are defensive.
      path: after?.ref.path ?? event.data?.before?.ref.path ?? event.document,
      after: after?.exists ? after.data() : undefined,
    });
    // No ordering key on purpose: versions make ordering unnecessary, and ordered delivery
    // would serialize messages and slow down retries.
    const messageId = await getTopic().publishMessage({
      json: change,
      attributes: { path: change.path, op: change.op },
    });
    logger.debug('change published', { path: change.path, op: change.op, version: change.version, messageId });
  });
}

export const replicateCustomers = replicate('customers/{customerId}');
export const replicateOrders = replicate('customers/{customerId}/orders/{orderId}');
