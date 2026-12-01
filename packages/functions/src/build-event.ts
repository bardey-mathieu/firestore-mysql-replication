import { encodeDocument, isoToMicros, type ChangeEvent } from '@fmr/core';

/**
 * Builds the change event published for one Firestore write. Pure function, unit-tested.
 *
 *  - `eventId`: CloudEvent id. It is identical when Functions retries the same trigger, which lets
 *    the consumer deduplicate its error entries;
 *  - `version`: commit time of the write (CloudEvent `time`), the same for creates, updates and deletes.
 */
export function buildChangeEvent(input: {
  id: string;
  time: string;
  path: string;
  after: Record<string, unknown> | undefined;
}): ChangeEvent {
  return {
    eventId: input.id,
    path: input.path,
    op: input.after === undefined ? 'delete' : 'upsert',
    data: input.after === undefined ? null : encodeDocument(input.after),
    version: isoToMicros(input.time),
  };
}
