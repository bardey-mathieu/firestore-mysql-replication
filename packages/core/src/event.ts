import { z } from 'zod';

/**
 * Contract between the Firebase trigger (producer) and the Cloud Run consumer.
 *
 * `version` is the Firestore commit time of the change, in microseconds since the epoch.
 * Firestore commit times are monotonic per document, so comparing versions tells which of
 * two changes to the same document is the most recent, whatever order Pub/Sub delivers them in.
 * (≈1.8e15 today: well within Number.MAX_SAFE_INTEGER.)
 *
 * `eventId` is capped at 255 characters, the size of `replication_errors.event_id`: a longer id
 * could not be parked and would loop on Pub/Sub retries instead.
 */
export const changeEventSchema = z
  .object({
    eventId: z.string().min(1).max(255),
    path: z.string().regex(/^[^/]+(\/[^/]+)*$/, 'expected a document path such as "customers/c1"'),
    op: z.enum(['upsert', 'delete']),
    data: z.record(z.string(), z.unknown()).nullable(),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .refine((e) => (e.op === 'delete') === (e.data === null), {
    message: 'data must be null for a delete and an object for an upsert',
  })
  .refine((e) => e.path.split('/').length % 2 === 0, {
    message: 'path must point to a document (even number of segments)',
  });

export type ChangeEvent = z.infer<typeof changeEventSchema>;
