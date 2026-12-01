import express, { type Request, type Response } from 'express';
import {
  applyEvent,
  changeEventSchema,
  errorMessage,
  isPermanent,
  recordError,
  replayErrors,
  type Executor,
  type TableMapping,
} from '@fmr/core';
import { decodeData, pushBodySchema } from './pubsub.js';
import { log } from './logger.js';

/**
 * HTTP contract with Pub/Sub (push subscription):
 *  - 2xx  → acknowledged (applied, ignored, stale, or stored in replication_errors);
 *  - any other status → not acknowledged: Pub/Sub redelivers with backoff, then sends the
 *    message to the dead-letter topic.
 *
 * Authentication is done by Cloud Run itself (service deployed without unauthenticated access,
 * push subscription signing its requests with an OIDC token): no token handling in the code.
 *
 * Health check path: `/health`, not `/healthz`. Cloud Run reserves some paths ending in "z"
 * and answers them itself, so `/healthz` would never reach the container.
 */
export function createApp(deps: { db: Executor; mappings: readonly TableMapping[] }) {
  const app = express();
  app.disable('x-powered-by');
  // A Firestore document is at most 1 MiB; base64 and the JSON envelope add about a third.
  app.use(express.json({ limit: '2mb' }));

  /**
   * Parks a permanently failing message in replication_errors and acknowledges it. If the
   * database cannot store it either, answers 503 so that Pub/Sub keeps the message.
   */
  async function park(
    res: Response,
    entry: Parameters<typeof recordError>[1],
    logMessage: string,
    fields: Record<string, unknown>,
  ) {
    try {
      await recordError(deps.db, entry);
    } catch (err) {
      log.warn('could not store the failed event, Pub/Sub will retry', { ...fields, error: errorMessage(err) });
      res.status(503).send('retry');
      return;
    }
    log.error(logMessage, { ...fields, error: errorMessage(entry.error) });
    res.status(204).end();
  }

  // Liveness only: it does not query MySQL, so a database outage does not get healthy
  // instances restarted (the outage is handled by Pub/Sub retries).
  app.get('/health', (_req, res) => {
    res.status(200).send('ok');
  });

  app.post('/pubsub', async (req: Request, res: Response) => {
    const body = pushBodySchema.safeParse(req.body);
    if (!body.success) {
      // Pub/Sub never sends this; the request comes from somewhere else.
      log.warn('invalid push body', { issues: body.error.issues });
      res.status(400).send('invalid push body');
      return;
    }
    const { messageId } = body.data.message;
    const raw = decodeData(body.data.message.data);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      // Not JSON: the raw text is kept, but such an entry cannot be replayed automatically.
      await park(res, { eventId: `message:${messageId}`, rawPayload: raw, error: err }, 'payload is not JSON', {
        messageId,
      });
      return;
    }

    const parsed = changeEventSchema.safeParse(payload);
    if (!parsed.success) {
      // Reuse the producer's event id when there is a usable one, so that redeliveries of the
      // same bad event update a single entry.
      const eventId = (payload as { eventId?: unknown } | null)?.eventId;
      const usableId = typeof eventId === 'string' && eventId.length > 0 && eventId.length <= 255;
      await park(
        res,
        {
          eventId: usableId ? eventId : `message:${messageId}`,
          rawPayload: raw,
          error: new Error(`invalid change event: ${parsed.error.message}`),
        },
        'invalid change event',
        { messageId },
      );
      return;
    }

    const event = parsed.data;
    try {
      const result = await applyEvent(deps.db, deps.mappings, event);
      log.info('event applied', {
        ...result,
        path: event.path,
        op: event.op,
        version: event.version,
        eventId: event.eventId,
      });
      res.status(204).end();
    } catch (err) {
      if (isPermanent(err)) {
        await park(
          res,
          { eventId: event.eventId, path: event.path, payload: event, error: err },
          'event stored in replication_errors',
          {
            path: event.path,
            eventId: event.eventId,
          },
        );
        return;
      }
      log.warn('transient failure, Pub/Sub will retry', {
        path: event.path,
        eventId: event.eventId,
        deliveryAttempt: body.data.deliveryAttempt,
        error: errorMessage(err),
      });
      res.status(503).send('retry');
    }
  });

  // Replays the events stored in replication_errors once their cause is fixed (mapping, schema).
  // Optional `?limit=` (1..1000, default 100); call it again until `replayed` is 0.
  app.post('/replay-errors', async (req: Request, res: Response) => {
    try {
      const summary = await replayErrors(deps.db, deps.mappings, Number(req.query.limit ?? 100));
      log.info('errors replayed', { ...summary });
      res.json(summary);
    } catch (err) {
      log.error('replay interrupted', { error: errorMessage(err) });
      res.status(503).json({ error: errorMessage(err) });
    }
  });

  return app;
}
