/**
 * Makes Firestore values JSON-safe before they go through Pub/Sub.
 *
 * Firestore types are detected by shape (duck typing) so this module does not depend on the
 * Firebase SDK. Special values are tagged with `__type` and decoded by the converters in
 * `convert.ts`.
 */
export type Encoded = null | boolean | number | string | Encoded[] | { [key: string]: Encoded };

interface TimestampLike {
  seconds: number;
  nanoseconds: number;
  toDate(): Date;
}

// The Admin SDK classes expose these fields as prototype getters (`seconds`, `latitude`,
// `firestore`...), which is why the checks read properties instead of using Object.keys().
// Order matters in encodeValue(): a plain map `{ latitude, longitude }` is indistinguishable
// from a GeoPoint and is encoded as one.
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isTimestamp = (v: unknown): v is TimestampLike =>
  isObject(v) && typeof v.toDate === 'function' && typeof v.seconds === 'number' && typeof v.nanoseconds === 'number';
const isGeoPoint = (v: unknown): v is { latitude: number; longitude: number } =>
  isObject(v) && typeof v.latitude === 'number' && typeof v.longitude === 'number' && Object.keys(v).length <= 2;
const isDocRef = (v: unknown): v is { path: string; firestore: unknown } =>
  isObject(v) && typeof v.path === 'string' && 'firestore' in v;

export function encodeValue(value: unknown): Encoded {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return { __type: 'timestamp', value: value.toISOString() };
  if (isTimestamp(value)) {
    // toDate() loses the sub-millisecond part: rebuild the fraction from the nanoseconds.
    const iso = value
      .toDate()
      .toISOString()
      .replace(/\.\d{3}Z$/, '');
    const nanos = String(value.nanoseconds).padStart(9, '0');
    return { __type: 'timestamp', value: `${iso}.${nanos}Z` };
  }
  if (value instanceof Uint8Array) return { __type: 'bytes', value: Buffer.from(value).toString('base64') };
  if (isDocRef(value)) return { __type: 'reference', path: value.path };
  if (isGeoPoint(value)) return { __type: 'geopoint', latitude: value.latitude, longitude: value.longitude };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (isObject(value)) {
    const out: Record<string, Encoded> = {};
    for (const [k, v] of Object.entries(value)) out[k] = encodeValue(v);
    return out;
  }
  return null;
}

export function encodeDocument(data: Record<string, unknown>): Record<string, Encoded> {
  return encodeValue(data) as Record<string, Encoded>;
}
