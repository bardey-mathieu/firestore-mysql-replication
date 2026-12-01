import { describe, expect, it } from 'vitest';
import { encodeDocument } from '../src/index.js';

// Minimal stand-ins for Firestore types (detected by shape, no SDK needed).
const timestamp = (seconds: number, nanoseconds: number) => ({
  seconds,
  nanoseconds,
  toDate: () => new Date(seconds * 1000 + Math.floor(nanoseconds / 1e6)),
});

describe('encodeDocument', () => {
  it('tags Firestore special types and keeps nanoseconds', () => {
    const encoded = encodeDocument({
      createdAt: timestamp(1_764_500_000, 123_456_789),
      location: { latitude: 44.84, longitude: -0.58 },
      owner: { path: 'customers/c1', firestore: {} },
      avatar: new Uint8Array([1, 2, 3]),
      nested: { list: [1, 'two', null, undefined] },
      missing: undefined,
      nan: Number.NaN,
    });
    expect(encoded).toEqual({
      createdAt: { __type: 'timestamp', value: '2025-11-30T10:53:20.123456789Z' },
      location: { __type: 'geopoint', latitude: 44.84, longitude: -0.58 },
      owner: { __type: 'reference', path: 'customers/c1' },
      avatar: { __type: 'bytes', value: 'AQID' },
      nested: { list: [1, 'two', null, null] },
      missing: null,
      nan: null,
    });
    // Survives the JSON round trip through Pub/Sub unchanged.
    expect(JSON.parse(JSON.stringify(encoded))).toEqual(encoded);
  });
});
