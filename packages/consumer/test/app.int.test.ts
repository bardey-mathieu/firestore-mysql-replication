import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { RowDataPacket } from 'mysql2/promise';
import { mappings } from '@fmr/core/example';
import { createApp } from '../src/app.js';
import { resetSchema, testPool } from '../../core/test/helpers.js';

const pool = testPool();
afterAll(() => pool.end());
beforeEach(() => resetSchema(pool));
const app = createApp({ db: pool, mappings });

let n = 0;
const push = (event: unknown) => ({
  message: { messageId: `m${++n}`, data: Buffer.from(JSON.stringify(event)).toString('base64') },
});
const order = (version: number, status: string) => ({
  eventId: `o1@${version}`,
  path: 'customers/c1/orders/o1',
  op: 'upsert',
  data: { status, totalCents: 1000, currency: 'EUR' },
  version,
});

describe('consumer end to end (HTTP → MySQL)', () => {
  it('applies out-of-order and duplicated pushes to the latest state', async () => {
    for (const e of [order(3, 'shipped'), order(1, 'pending'), order(3, 'shipped'), order(2, 'paid')]) {
      expect((await request(app).post('/pubsub').send(push(e))).status).toBe(204);
    }
    const [rows] = await pool.query<RowDataPacket[]>('SELECT status, _version FROM orders');
    expect(rows).toEqual([{ status: 'shipped', _version: 3 }]);
  });

  it('parks a permanent failure, then replays it through POST /replay-errors', async () => {
    const bad = { ...order(5, 'paid'), data: { status: 'paid', currency: 'EUROS' } };
    expect((await request(app).post('/pubsub').send(push(bad))).status).toBe(204);
    const [errors] = await pool.query<RowDataPacket[]>('SELECT event_id, error FROM replication_errors');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.error).toMatch(/ER_DATA_TOO_LONG|Data too long/);

    // Cause fixed on the database side (wider column), then replay.
    await pool.query('ALTER TABLE orders MODIFY currency VARCHAR(8) NULL');
    const res = await request(app).post('/replay-errors');
    expect(res.body).toMatchObject({ replayed: 1, resolved: 1 });
    const [rows] = await pool.query<RowDataPacket[]>('SELECT currency FROM orders');
    expect(rows).toEqual([{ currency: 'EUROS' }]);
  });
});
