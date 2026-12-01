import { date, int, json, oneOf, str } from '../convert.js';
import type { TableMapping } from '../mapping.js';

/**
 * Example domain: customers and their orders (a subcollection).
 * Adding a replicated collection = one entry here + its table in schema/ + one trigger in
 * packages/functions/src/index.ts.
 */
const plan = oneOf(['free', 'pro', 'business'] as const);
const orderStatus = oneOf(['pending', 'paid', 'shipped', 'cancelled', 'refunded'] as const);

export const mappings: readonly TableMapping[] = [
  {
    pattern: 'customers/{customerId}',
    table: 'customers',
    key: (p) => ({ id: p.customerId ?? null }),
    columns: (d) => ({
      name: str(d.name, 'name'),
      email: str(d.email, 'email'),
      plan: plan(d.plan, 'plan'),
      created_at: date(d.createdAt, 'createdAt'),
    }),
  },
  {
    pattern: 'customers/{customerId}/orders/{orderId}',
    table: 'orders',
    key: (p) => ({ customer_id: p.customerId ?? null, id: p.orderId ?? null }),
    columns: (d) => ({
      status: orderStatus(d.status, 'status'),
      total_cents: int(d.totalCents, 'totalCents'),
      currency: str(d.currency, 'currency'),
      items: json(d.items),
      created_at: date(d.createdAt, 'createdAt'),
    }),
  },
];
