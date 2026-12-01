import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Executor } from '@fmr/core';
import { mappings } from '@fmr/core/example';
import { createApp } from '../src/app.js';

// Fake pool: records the SQL it receives, and can fail on demand.
function fakeDb(fail?: (sql: string) => Error | undefined) {
  const calls: string[] = [];
  const db = {
    execute: vi.fn(async (sql: string) => {
      calls.push(sql);
      const err = fail?.(sql);
      if (err) throw err;
      return [{ affectedRows: 1 }, []];
    }),
  } as unknown as Executor;
  return { db, calls };
}

const push = (payload: unknown, messageId = 'm1') => ({
  message: {
    messageId,
    data: Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)).toString('base64'),
  },
  subscription: 'projects/p/subscriptions/s',
});

const event = { eventId: 'e1', path: 'customers/c1', op: 'upsert', data: { name: 'Ada', plan: 'pro' }, version: 10 };

describe('POST /pubsub', () => {
  it('applies a valid event and acknowledges it', async () => {
    const { db, calls } = fakeDb();
    const res = await request(createApp({ db, mappings })).post('/pubsub').send(push(event));
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^INSERT INTO `customers`/);
  });

  it('stores an invalid event in replication_errors and acknowledges it', async () => {
    const { db, calls } = fakeDb();
    const res = await request(createApp({ db, mappings }))
      .post('/pubsub')
      .send(push({ ...event, version: 'x' }));
    expect(res.status).toBe(204);
    expect(calls[0]).toMatch(/INSERT INTO replication_errors/);
  });

  it('stores a non-JSON payload and acknowledges it', async () => {
    const { db, calls } = fakeDb();
    const res = await request(createApp({ db, mappings })).post('/pubsub').send(push('not json'));
    expect(res.status).toBe(204);
    expect(calls[0]).toMatch(/INSERT INTO replication_errors/);
  });

  it('stores an unmappable value (permanent) and acknowledges it', async () => {
    const { db, calls } = fakeDb();
    const res = await request(createApp({ db, mappings }))
      .post('/pubsub')
      .send(push({ ...event, data: { plan: 'platinum' } }));
    expect(res.status).toBe(204);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/INSERT INTO replication_errors/);
  });

  it('answers 503 on a transient database error so that Pub/Sub retries', async () => {
    const lost = Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
    const { db } = fakeDb((sql) => (sql.startsWith('INSERT INTO `customers`') ? lost : undefined));
    const res = await request(createApp({ db, mappings })).post('/pubsub').send(push(event));
    expect(res.status).toBe(503);
  });

  it('answers 503 when a permanent failure cannot be stored, so that Pub/Sub keeps the message', async () => {
    const lost = Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
    const { db } = fakeDb((sql) => (sql.includes('replication_errors') ? lost : undefined));
    const res = await request(createApp({ db, mappings }))
      .post('/pubsub')
      .send(push({ ...event, data: { plan: 'platinum' } }));
    expect(res.status).toBe(503);
  });

  it('answers 400 to a request that is not a Pub/Sub push', async () => {
    const { db } = fakeDb();
    const res = await request(createApp({ db, mappings })).post('/pubsub').send({ hello: 'world' });
    expect(res.status).toBe(400);
  });
});

describe('GET /health', () => {
  it('is up', async () => {
    const { db } = fakeDb();
    expect((await request(createApp({ db, mappings })).get('/health')).status).toBe(200);
  });
});
