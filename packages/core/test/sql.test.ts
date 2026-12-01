import { describe, expect, it } from 'vitest';
import { MappingError, buildTombstone, buildUpsert } from '../src/index.js';

describe('buildUpsert', () => {
  const s = buildUpsert('orders', { customer_id: 'c1', id: 'o1' }, { status: 'paid', total_cents: 1200 }, 42);

  it('binds key, data and version as parameters', () => {
    expect(s.values).toEqual(['c1', 'o1', 'paid', 1200, 42]);
    expect(s.sql).toContain(
      'INSERT INTO `orders` (`customer_id`, `id`, `status`, `total_cents`, `_version`, `_deleted`)',
    );
    expect(s.sql).toContain('VALUES (?, ?, ?, ?, ?, 0) AS new');
  });

  it('updates data columns only for a newer version, and the version last', () => {
    expect(s.sql).toContain('`status` = IF(new.`_version` > `orders`.`_version`, new.`status`, `orders`.`status`)');
    expect(s.sql).not.toContain('`customer_id` = IF');
    expect(s.sql.trim().endsWith('`_version` = GREATEST(`orders`.`_version`, new.`_version`)')).toBe(true);
  });

  it('refuses identifiers that could inject SQL, as a permanent mapping error', () => {
    const build = () => buildUpsert('orders', { id: 'x' }, { 'status`; DROP TABLE orders; --': 'x' }, 1);
    expect(build).toThrow(/identifier/);
    expect(build).toThrow(MappingError);
  });

  it('refuses the technical columns in a mapping', () => {
    expect(() => buildUpsert('orders', { id: 'x' }, { _version: 1 }, 1)).toThrow(/reserved/);
  });
});

describe('buildTombstone', () => {
  it('inserts or flags the row as deleted, clears its data, versioned', () => {
    const s = buildTombstone('customers', { id: 'c1' }, { name: null, plan: null }, 7);
    expect(s.values).toEqual(['c1', null, null, 7]);
    expect(s.sql).toContain('VALUES (?, ?, ?, ?, 1) AS new');
    expect(s.sql).toContain('`name` = IF(new.`_version` > `customers`.`_version`, new.`name`, `customers`.`name`)');
    expect(s.sql).toContain('`_deleted` = IF(new.`_version` > `customers`.`_version`, 1, `customers`.`_deleted`)');
    expect(s.sql.trim().endsWith('`_version` = GREATEST(`customers`.`_version`, new.`_version`)')).toBe(true);
  });
});
