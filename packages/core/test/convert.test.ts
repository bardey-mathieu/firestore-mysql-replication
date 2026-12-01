import { describe, expect, it } from 'vitest';
import { MappingError, bool, date, int, json, oneOf, str } from '../src/index.js';

describe('converters', () => {
  it('turn missing values into NULL', () => {
    for (const f of [str, int, bool, date, json]) {
      expect(f(undefined)).toBeNull();
      expect(f(null)).toBeNull();
    }
  });
  it('convert valid values', () => {
    expect(str(42)).toBe('42');
    expect(int('-12')).toBe(-12);
    expect(bool(false)).toBe(false);
    expect(date({ __type: 'timestamp', value: '2026-11-30T10:00:00.123456789Z' })).toEqual(
      new Date('2026-11-30T10:00:00.123Z'),
    );
    expect(json({ a: [1, 2] })).toBe('{"a":[1,2]}');
  });
  it('raise a MappingError on the wrong type, naming the field', () => {
    expect(() => int('12.5', 'totalCents')).toThrow(MappingError);
    expect(() => int('12.5', 'totalCents')).toThrow(/totalCents/);
    expect(() => str({ a: 1 })).toThrow(MappingError);
    expect(() => bool('yes')).toThrow(MappingError);
    expect(() => date('not a date')).toThrow(MappingError);
  });
  it('enforce enumerations', () => {
    const status = oneOf(['paid', 'pending'] as const);
    expect(status('paid')).toBe('paid');
    expect(() => status('lost', 'status')).toThrow(/"lost" is not one of paid, pending/);
  });
});
