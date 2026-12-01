import { describe, expect, it } from 'vitest';
import { changeEventSchema, isoToMicros, timestampToMicros } from '../src/index.js';

describe('isoToMicros', () => {
  it('keeps microsecond precision from a nanosecond timestamp', () => {
    expect(isoToMicros('2026-11-30T18:44:25.054318123Z')).toBe(Date.UTC(2026, 10, 30, 18, 44, 25) * 1000 + 54318);
  });
  it('handles missing or short fractions and offsets', () => {
    expect(isoToMicros('2026-01-01T00:00:00Z')).toBe(Date.UTC(2026, 0, 1) * 1000);
    expect(isoToMicros('2026-01-01T00:00:00.5Z')).toBe(Date.UTC(2026, 0, 1) * 1000 + 500_000);
    expect(isoToMicros('2026-01-01T01:00:00.000001+01:00')).toBe(Date.UTC(2026, 0, 1) * 1000 + 1);
  });
  it('orders two commits in the same millisecond', () => {
    expect(isoToMicros('2026-01-01T00:00:00.000002Z')).toBeGreaterThan(isoToMicros('2026-01-01T00:00:00.000001Z'));
  });
  it('rejects invalid input', () => {
    expect(() => isoToMicros('yesterday')).toThrow();
  });
});

describe('timestampToMicros', () => {
  it('converts seconds and nanoseconds', () => {
    expect(timestampToMicros({ seconds: 10, nanoseconds: 1_999 })).toBe(10_000_001);
  });
});

describe('changeEventSchema', () => {
  const valid = { eventId: 'e1', path: 'customers/c1', op: 'upsert', data: { name: 'A' }, version: 1 };
  it('accepts an upsert and a delete', () => {
    expect(changeEventSchema.safeParse(valid).success).toBe(true);
    expect(changeEventSchema.safeParse({ ...valid, op: 'delete', data: null }).success).toBe(true);
  });
  it('rejects inconsistent op and data', () => {
    expect(changeEventSchema.safeParse({ ...valid, data: null }).success).toBe(false);
    expect(changeEventSchema.safeParse({ ...valid, op: 'delete' }).success).toBe(false);
  });
  it('rejects collection paths and bad versions', () => {
    expect(changeEventSchema.safeParse({ ...valid, path: 'customers' }).success).toBe(false);
    expect(changeEventSchema.safeParse({ ...valid, path: 'customers/c1/orders' }).success).toBe(false);
    expect(changeEventSchema.safeParse({ ...valid, version: 1.5 }).success).toBe(false);
    expect(changeEventSchema.safeParse({ ...valid, version: -1 }).success).toBe(false);
  });
});
