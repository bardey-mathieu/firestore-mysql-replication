import { describe, expect, it } from 'vitest';
import { matchPath, resolveMapping, validateMappings, type TableMapping } from '../src/index.js';
import { mappings } from '../src/example/mappings.js';

describe('matchPath', () => {
  it('extracts placeholders', () => {
    expect(matchPath('customers/{customerId}/orders/{orderId}', 'customers/c1/orders/o9')).toEqual({
      customerId: 'c1',
      orderId: 'o9',
    });
  });
  it('rejects different literals or depths', () => {
    expect(matchPath('customers/{id}', 'users/u1')).toBeNull();
    expect(matchPath('customers/{id}', 'customers/c1/orders/o1')).toBeNull();
  });
});

describe('resolveMapping', () => {
  it('finds the mapping of a subcollection document', () => {
    const r = resolveMapping(mappings, 'customers/c1/orders/o1');
    expect(r?.mapping.table).toBe('orders');
    expect(r?.mapping.key(r.params)).toEqual({ customer_id: 'c1', id: 'o1' });
  });
  it('ignores unmapped collections', () => {
    expect(resolveMapping(mappings, 'audit/a1')).toBeNull();
  });
});

describe('validateMappings', () => {
  const base: TableMapping = { pattern: 'a/{id}', table: 'a', key: () => ({}), columns: () => ({}) };
  it('accepts the example mappings', () => {
    expect(() => validateMappings(mappings)).not.toThrow();
  });
  it('rejects unsafe table names, duplicates and collection patterns', () => {
    expect(() => validateMappings([{ ...base, table: 'a; DROP TABLE x' }])).toThrow(/table name/);
    expect(() => validateMappings([base, base])).toThrow(/duplicate/);
    expect(() => validateMappings([{ ...base, pattern: 'a' }])).toThrow(/documents/);
  });
});
