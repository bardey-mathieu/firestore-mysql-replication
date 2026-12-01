# firestore-mysql-replication

[![CI](https://github.com/bardey-mathieu/firestore-mysql-replication/actions/workflows/ci.yml/badge.svg)](https://github.com/bardey-mathieu/firestore-mysql-replication/actions/workflows/ci.yml)

Near real-time replication of Firestore documents into MySQL, on Google Cloud:
**Firebase Functions → Pub/Sub → Cloud Run → Cloud SQL (MySQL)**.

Firestore is great for the app (offline sync, realtime listeners, security rules) and bad at
everything an SQL database is for: joins, aggregates, reporting, back-office search, cost analysis.
This project keeps a relational copy of selected collections, a few seconds behind, without
touching the app code.

It is a from-scratch rewrite of the pattern behind a replication service I designed and ran in
production for a consumer AI app (2025–2026). No code or data from that product is included.

## Guarantees

Pub/Sub delivers **at least once** and **in no particular order**; Functions can fire a trigger
more than once. The consumer is built so that none of this matters:

| Situation                                     | Result                                                         |
| --------------------------------------------- | -------------------------------------------------------------- |
| Same event delivered twice (or ten times)     | Applied once, later copies are no-ops                          |
| Older change delivered after a newer one      | Ignored, the newer state stays                                 |
| Delete delivered before the create it follows | Row stays deleted                                              |
| Late create delivered after a delete          | Row stays deleted                                              |
| Same set of events, any order, any duplicates | **Same final table state** (tested with randomized deliveries) |
| Value that cannot be mapped, schema mismatch  | Event parked in `replication_errors`, replayed once fixed      |
| Database down, deadlock, timeout              | `503`, Pub/Sub retries with backoff, then dead-letter topic    |

## Architecture

```mermaid
flowchart LR
  A[App] -->|writes| F[(Firestore)]
  F -->|onDocumentWritten| T[Firebase Functions<br/>one trigger per collection]
  T -->|change event JSON| P[[Pub/Sub topic]]
  P -->|push, OIDC| C[Cloud Run consumer]
  P -.->|after N attempts| D[[dead-letter topic]]
  C -->|versioned upsert / tombstone| M[(Cloud SQL MySQL)]
  C -->|permanent failures| E[(replication_errors)]
  E -->|POST /replay-errors| C
  B[backfill script] -->|same versioned writes| M
```

The trigger does as little as possible: serialize the change and publish it. Every decision
(mapping, versions, errors) lives in the consumer, which can be changed and redeployed without
touching Firestore or the app.

The change event:

```json
{
  "eventId": "8b1c…",
  "path": "customers/c42/orders/o7",
  "op": "upsert",
  "data": {
    "status": "paid",
    "totalCents": 4990,
    "createdAt": { "__type": "timestamp", "value": "2026-11-30T09:15:00.123456789Z" }
  },
  "version": 1796030100123456
}
```

`version` is the Firestore **commit time** of the write, in microseconds. Firestore commit times
are monotonic per document, which is what makes the ordering problem solvable.

## How it works

### Versioned writes

Every replicated table has three technical columns: `_version` (commit time of the last applied
change), `_deleted` (tombstone) and `_synced_at` (when MySQL last changed the row, for lag
monitoring). A write is a single statement:

```sql
INSERT INTO orders (customer_id, id, status, total_cents, _version, _deleted)
VALUES (?, ?, ?, ?, ?, 0) AS new
ON DUPLICATE KEY UPDATE
  status      = IF(new._version > orders._version, new.status, orders.status),
  total_cents = IF(new._version > orders._version, new.total_cents, orders.total_cents),
  _deleted    = IF(new._version > orders._version, 0, orders._deleted),
  _version    = GREATEST(orders._version, new._version)   -- must stay last
```

MySQL evaluates these assignments left to right, each one seeing the previous ones: `_version` is
updated **last** so that every `IF` compares against the version currently stored. No read before
write, no transaction, no lock held across round trips. The affected-rows count tells what happened
(1 inserted, 2 updated, 0 stale), which requires a pool created **without** the `FOUND_ROWS` flag.

Every connection also runs in **strict SQL mode**, whatever the server default. Without it, MySQL
silently truncates a value that does not fit (`'EUROS'` stored as `'EUR'` in a `CHAR(3)`) and the
event would be reported as applied; in strict mode the write fails and the event is parked.

### Deletes

A delete is a newer write that flags the row `_deleted = 1` and resets its data columns. The row
keeps its version, so an older create arriving late cannot bring it back. Resetting the data is not
cosmetic: without it, a delete delivered after the create would keep the data while one delivered
before would not, and the final state would depend on delivery order. Applications query
`WHERE _deleted = 0` (or through a view); a periodic purge of old tombstones is possible once they
are older than the maximum redelivery window.

### Errors: permanent vs transient

- **Permanent** (invalid payload, value of the wrong type, unknown enum value, column too short,
  missing table…): retrying the same event cannot succeed. The consumer acknowledges it, stores it in
  `replication_errors` (deduplicated by event id, with an attempt counter) and keeps going: one bad
  document does not block the stream.
- **Transient** (lost connection, deadlock, lock wait timeout, saturated pool…): the consumer answers
  `503`, Pub/Sub retries with exponential backoff, then moves the message to the dead-letter topic.

Once the cause of a permanent error is fixed (mapping, schema), `POST /replay-errors` (or
`npm run replay-errors`) re-applies the parked events. Replaying is always safe: versions prevent an
old event from overwriting newer data, even while live traffic continues.

### Mappings

A collection is replicated by declaring how its documents become rows
([`packages/core/src/example/mappings.ts`](packages/core/src/example/mappings.ts)):

```ts
{
  pattern: 'customers/{customerId}/orders/{orderId}',
  table: 'orders',
  key: (p) => ({ customer_id: p.customerId, id: p.orderId }),
  columns: (d) => ({
    status: orderStatus(d.status, 'status'),     // enum enforced here: Firestore has none
    total_cents: int(d.totalCents, 'totalCents'),
    items: json(d.items),
    created_at: date(d.createdAt, 'createdAt'),
  }),
}
```

Converters turn missing fields into `NULL` and reject wrong types with a message naming the field,
rather than writing garbage. Table and column names are validated before they reach SQL; values are
always bound parameters.

### Backfill

`npm run backfill -- "customers/{customerId}/orders/{orderId}"` reads the collection (collection
group, paginated by document id) and applies every document with its own `updateTime` as version.
It can run **while live replication is active**: whichever write is newer wins, in either order.

### Connection pool

`pool.execute()` borrows and returns connections automatically, including when the query throws:
the code never calls `getConnection()` / `release()` by hand, which is where pool leaks (and the 504s
they cause on Cloud Run under load) usually come from. The pool is small on purpose: Cloud Run scales
by instances, so `max instances × MYSQL_POOL_SIZE` must stay under MySQL's `max_connections`. An
integration test pushes 300 concurrent writes through a pool of 2.

## Repository layout

```
packages/
  core/        change event contract, path matching, converters, versioned SQL, error store
  functions/   Firestore triggers → Pub/Sub (bundled with esbuild for deployment)
  consumer/    Cloud Run service (Express): /pubsub, /replay-errors, /health; backfill and replay CLIs
schema/        MySQL schema of the example tables + replication_errors
```

TypeScript (strict), npm workspaces, Vitest, ESLint, esbuild. Node.js 22.9+.

`@fmr/core` is never published nor compiled on its own: its `exports` point to the TypeScript
sources, and esbuild bundles it into the consumer image and into the functions. The consumer
declares it as a dependency (resolved to the local workspace). The functions deliberately **do
not**: `firebase deploy` uploads `packages/functions` alone and Cloud Build runs `npm install`
there, outside the workspace, so a declared `@fmr/core` would be looked up on the public npm
registry. Everything the functions need from it is already inside `lib/index.js`.

## Run it locally

Requires Node.js 22.9+ and a MySQL 8.0.19+ server.

```bash
npm install
cp .env.example .env                          # adjust MYSQL_URL (read by npm start, the CLIs and the integration tests)
mysql -u root -e "CREATE DATABASE replication_test"
mysql -u root replication_test < schema/001_init.sql

npm test                                      # unit tests, no database
npm run test:integration                      # against the MySQL in MYSQL_URL
npm run build && npm start                    # consumer on http://localhost:8080
```

Send a change by hand, the way Pub/Sub would:

```bash
EVENT='{"eventId":"e1","path":"customers/c1","op":"upsert","data":{"name":"Ada","plan":"pro"},"version":1796030100000001}'
curl -i -X POST localhost:8080/pubsub -H 'content-type: application/json' \
  -d "{\"message\":{\"messageId\":\"1\",\"data\":\"$(printf %s "$EVENT" | base64 -w0)\"}}"
```

> MySQL 8 authenticates with `caching_sha2_password`. Over plain TCP, mysql2 refuses to fetch the
> server key unless told to: use TLS, the Unix socket (as Cloud Run does with Cloud SQL), or, for a
> throwaway local database only, `allowPublicKeyRetrieval` (what the test helper does).

## Deploy on Google Cloud

See [docs/deploy.md](docs/deploy.md): topics and dead-letter topic, Cloud Run service with Cloud SQL,
authenticated push subscription, Firebase triggers.

## Adding a collection

1. A mapping in `packages/core/src/example/mappings.ts`.
2. Its table in `schema/`, with `_version`, `_deleted`, `_synced_at` and nullable data columns.
3. A trigger in `packages/functions/src/index.ts` (`replicate('your/{pattern}')`).
4. Deploy, then `npm run backfill -- "your/{pattern}"` for the existing documents.

## Not included (on purpose)

- **Schema migrations**: the schema is plain SQL; a real project would use its migration tool.
- **Exactly-once delivery**: not needed, every write is idempotent.
- **Ordering keys**: not needed either. They would serialize delivery per document and make a
  single failing message block the ones behind it.
- **Field-level diffs**: the whole document is sent on each write. Fine for typical documents;
  very large documents would justify sending only changed fields.

## License

MIT
