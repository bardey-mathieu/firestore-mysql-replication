import { describe, expect, it } from 'vitest';
import { changeEventSchema } from '@fmr/core';
import { buildChangeEvent } from '../src/build-event.js';

describe('buildChangeEvent', () => {
  it('builds a valid upsert with the commit time as version', () => {
    const event = buildChangeEvent({
      id: 'evt-1',
      time: '2026-11-30T10:00:00.000123Z',
      path: 'customers/c1',
      after: { name: 'Ada', tags: ['vip'] },
    });
    expect(event).toEqual({
      eventId: 'evt-1',
      path: 'customers/c1',
      op: 'upsert',
      data: { name: 'Ada', tags: ['vip'] },
      version: Date.UTC(2026, 10, 30, 10) * 1000 + 123,
    });
    expect(changeEventSchema.safeParse(event).success).toBe(true);
  });

  it('builds a delete when the document no longer exists', () => {
    const event = buildChangeEvent({
      id: 'evt-2',
      time: '2026-11-30T10:00:01Z',
      path: 'customers/c1',
      after: undefined,
    });
    expect(event.op).toBe('delete');
    expect(event.data).toBeNull();
    expect(changeEventSchema.safeParse(event).success).toBe(true);
  });
});
