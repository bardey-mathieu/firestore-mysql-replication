import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import {
  applyEvent,
  isPermanent,
  oneOf,
  recordError,
  replayErrors,
  str,
  type ChangeEvent,
  type TableMapping,
} from '../src/index.js';
import { mappings } from '../src/example/mappings.js';
import { resetSchema, testPool } from './helpers.js';

const pool = testPool();
afterAll(() => pool.end());
beforeEach(() => resetSchema(pool));

const upsert = (path: string, version: number, data: Record<string, unknown>): ChangeEvent => ({
  eventId: `${path}@${version}`,
  path,
  op: 'upsert',
  data,
  version,
});
const del = (path: string, version: number): ChangeEvent => ({
  eventId: `${path}@${version}`,
  path,
  op: 'delete',
  data: null,
  version,
});

async function customer(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM customers WHERE id = ?', [id]);
  return rows[0];
}

describe('applyEvent against MySQL', () => {
  it('inserts, then treats a redelivered event as a no-op', async () => {
    const e = upsert('customers/c1', 100, { name: 'Ada', plan: 'pro' });
    expect((await applyEvent(pool, mappings, e)).outcome).toBe('inserted');
    expect((await applyEvent(pool, mappings, e)).outcome).toBe('stale');
    expect(await customer('c1')).toMatchObject({ name: 'Ada', plan: 'pro', _version: 100, _deleted: 0 });
  });

  it('ignores an older event delivered after a newer one', async () => {
    await applyEvent(pool, mappings, upsert('customers/c1', 200, { name: 'New', plan: 'business' }));
    expect((await applyEvent(pool, mappings, upsert('customers/c1', 100, { name: 'Old', plan: 'free' }))).outcome).toBe(
      'stale',
    );
    expect(await customer('c1')).toMatchObject({ name: 'New', plan: 'business', _version: 200 });
  });

  it('keeps a deleted row deleted when an older create arrives late', async () => {
    await applyEvent(pool, mappings, upsert('customers/c1', 100, { name: 'Ada' }));
    await applyEvent(pool, mappings, del('customers/c1', 300));
    expect((await applyEvent(pool, mappings, upsert('customers/c1', 200, { name: 'Late' }))).outcome).toBe('stale');
    expect(await customer('c1')).toMatchObject({ name: null, _deleted: 1, _version: 300 });
    // A newer write (document recreated) brings it back.
    expect((await applyEvent(pool, mappings, upsert('customers/c1', 400, { name: 'Back' }))).outcome).toBe('updated');
    expect(await customer('c1')).toMatchObject({ name: 'Back', _deleted: 0, _version: 400 });
  });

  it('stores a tombstone when the delete arrives before the document was ever replicated', async () => {
    expect((await applyEvent(pool, mappings, del('customers/c9', 300))).outcome).toBe('inserted');
    expect((await applyEvent(pool, mappings, upsert('customers/c9', 100, { name: 'Ghost' }))).outcome).toBe('stale');
    expect(await customer('c9')).toMatchObject({ name: null, _deleted: 1, _version: 300 });
  });

  it('converges to the same state whatever the delivery order and duplicates', async () => {
    const history: ChangeEvent[] = [
      upsert('customers/c1', 1, { name: 'v1', plan: 'free' }),
      upsert('customers/c1', 2, { name: 'v2', plan: 'pro' }),
      del('customers/c1', 3),
      upsert('customers/c1', 4, { name: 'v4', plan: 'business' }),
      upsert('customers/c2', 1, { name: 'other' }),
      del('customers/c2', 2),
    ];
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let run = 0; run < 25; run++) {
      await resetSchema(pool);
      // Shuffled, with every event delivered between one and three times.
      const deliveries = history.flatMap((e) => Array.from({ length: 1 + Math.floor(random() * 3) }, () => e));
      deliveries.sort(() => random() - 0.5);
      for (const e of deliveries) await applyEvent(pool, mappings, e);
      expect(await customer('c1')).toMatchObject({ name: 'v4', plan: 'business', _deleted: 0, _version: 4 });
      expect(await customer('c2')).toMatchObject({ name: null, plan: null, _deleted: 1, _version: 2 });
    }
  });

  it('maps a subcollection with a composite key, JSON and timestamps', async () => {
    const data = {
      status: 'paid',
      totalCents: 4990,
      currency: 'EUR',
      items: [{ sku: 'A1', qty: 2 }],
      createdAt: { __type: 'timestamp', value: '2026-11-30T09:15:00.123456789Z' },
    };
    await applyEvent(pool, mappings, upsert('customers/c1/orders/o1', 10, data));
    await applyEvent(pool, mappings, upsert('customers/c2/orders/o1', 10, { ...data, totalCents: 100 }));
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM orders ORDER BY customer_id');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ customer_id: 'c1', id: 'o1', total_cents: 4990, items: [{ sku: 'A1', qty: 2 }] });
    expect((rows[0]!.created_at as Date).toISOString()).toBe('2026-11-30T09:15:00.123Z');
    expect(rows[1]).toMatchObject({ customer_id: 'c2', total_cents: 100 });
  });

  it('ignores collections without a mapping', async () => {
    expect((await applyEvent(pool, mappings, upsert('audit/a1', 1, { x: 1 }))).outcome).toBe('ignored');
  });

  it('classifies a schema mismatch as permanent', async () => {
    const err = await applyEvent(pool, mappings, upsert('customers/c1/orders/o1', 1, { currency: 'EUROS' })).catch(
      (e: unknown) => e,
    );
    expect((err as { code?: string }).code).toBe('ER_DATA_TOO_LONG');
    expect(isPermanent(err)).toBe(true);
  });

  it('rejects a value too long for its column even if the server is not in strict mode', async () => {
    // The session mode set by enforceStrictMode() wins over the server default.
    const [[{ mode }]] = (await pool.query('SELECT @@SESSION.sql_mode AS mode')) as unknown as [[{ mode: string }]];
    expect(mode).toContain('STRICT_ALL_TABLES');
    const err = await applyEvent(pool, mappings, upsert('customers/c1/orders/o1', 1, { currency: 'EUROS' })).catch(
      (e: unknown) => e,
    );
    expect(isPermanent(err)).toBe(true);
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM orders');
    expect(rows).toHaveLength(0);
  });

  it('does not exhaust a small pool under concurrent load', async () => {
    const small = testPool(2);
    try {
      const events = Array.from({ length: 300 }, (_, i) => upsert(`customers/c${i % 40}`, i + 1, { name: `n${i}` }));
      const results = await Promise.all(events.map((e) => applyEvent(small, mappings, e)));
      expect(results).toHaveLength(300);
      const [[{ n }]] = (await small.query('SELECT COUNT(*) AS n FROM customers')) as unknown as [[{ n: number }]];
      expect(n).toBe(40);
    } finally {
      await small.end();
    }
  });
});

describe('replication_errors', () => {
  it('records a failing event once, then replays it after the mapping is fixed', async () => {
    const bad = upsert('customers/c1', 50, { name: 'Ada', plan: 'enterprise' });
    const err = await applyEvent(pool, mappings, bad).catch((e: unknown) => e);
    expect(isPermanent(err)).toBe(true);
    await recordError(pool, { eventId: bad.eventId, path: bad.path, payload: bad, error: err });
    await recordError(pool, { eventId: bad.eventId, path: bad.path, payload: bad, error: err });
    const [[entry]] = (await pool.query('SELECT attempts, resolved_at FROM replication_errors')) as unknown as [
      [RowDataPacket],
    ];
    expect(entry).toMatchObject({ attempts: 2, resolved_at: null });

    // Same mapping: replay fails again and the entry stays open.
    expect(await replayErrors(pool, mappings)).toMatchObject({ replayed: 1, resolved: 0, failed: 1 });

    // Fixed mapping ("enterprise" is now a known plan): replay resolves it.
    const fixed: TableMapping[] = mappings.map((m) =>
      m.table !== 'customers'
        ? m
        : {
            ...m,
            columns: (d) => ({
              name: str(d.name),
              plan: oneOf(['free', 'pro', 'business', 'enterprise'] as const)(d.plan),
            }),
          },
    );
    expect(await replayErrors(pool, fixed)).toMatchObject({
      replayed: 1,
      resolved: 1,
      failed: 0,
      outcomes: { inserted: 1 },
    });
    expect(await customer('c1')).toMatchObject({ plan: 'enterprise', _version: 50 });
    expect(await replayErrors(pool, fixed)).toMatchObject({ replayed: 0 });
  });

  it('keeps the latest payload when the same event id fails again', async () => {
    const first = upsert('customers/c1', 10, { name: 'Old', plan: 'enterprise' });
    const second = { ...first, version: 20, data: { name: 'New', plan: 'enterprise' } };
    await recordError(pool, { eventId: first.eventId, path: first.path, payload: first, error: new Error('x') });
    await recordError(pool, { eventId: first.eventId, path: first.path, payload: second, error: new Error('y') });
    const [[entry]] = (await pool.query('SELECT attempts, payload, error FROM replication_errors')) as unknown as [
      [RowDataPacket],
    ];
    expect(entry).toMatchObject({ attempts: 2, payload: { version: 20 }, error: 'Error: y' });
  });

  it('falls back to the default batch size on a non-numeric limit', async () => {
    expect(await replayErrors(pool, mappings, Number('abc'))).toMatchObject({ replayed: 0 });
  });
});
