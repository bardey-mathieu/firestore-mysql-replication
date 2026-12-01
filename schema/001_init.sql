-- Example schema for the replicated collections, plus the error table used by the consumer.
-- MySQL 8.0.19+ (row alias syntax in INSERT ... ON DUPLICATE KEY UPDATE).
--
-- Conventions for every replicated table:
--   * the primary key is built from the document path (document id, plus parent ids for subcollections);
--   * `_version`  = Firestore commit time of the last applied change, in microseconds since the epoch.
--                   A change is applied only if its version is strictly greater: duplicates and
--                   out-of-order deliveries become no-ops;
--   * `_deleted`  = soft delete (tombstone). A deleted row keeps its version, so a late "create"
--                   delivered after the delete cannot bring it back;
--   * data columns are NULLable: a tombstone can arrive before the document was ever replicated.

CREATE TABLE IF NOT EXISTS customers (
  id          VARCHAR(128)    NOT NULL,
  name        VARCHAR(255)    NULL,
  email       VARCHAR(255)    NULL,
  plan        VARCHAR(32)     NULL,
  created_at  DATETIME(3)     NULL,
  _version    BIGINT UNSIGNED NOT NULL,
  _deleted    TINYINT(1)      NOT NULL DEFAULT 0,
  _synced_at  TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_customers_plan (plan)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Subcollection customers/{customerId}/orders/{orderId}: document ids are only unique within
-- their parent, hence the composite key.
CREATE TABLE IF NOT EXISTS orders (
  customer_id VARCHAR(128)    NOT NULL,
  id          VARCHAR(128)    NOT NULL,
  status      VARCHAR(32)     NULL,
  total_cents BIGINT          NULL,
  currency    CHAR(3)         NULL,
  items       JSON            NULL,
  created_at  DATETIME(3)     NULL,
  _version    BIGINT UNSIGNED NOT NULL,
  _deleted    TINYINT(1)      NOT NULL DEFAULT 0,
  _synced_at  TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (customer_id, id),
  KEY idx_orders_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Events that could not be applied for a permanent reason (invalid payload, unmapped value,
-- schema mismatch...). They are acknowledged to Pub/Sub, kept here, and replayed on demand
-- (POST /replay-errors) once the cause is fixed. Replaying is safe thanks to `_version`.
CREATE TABLE IF NOT EXISTS replication_errors (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id     VARCHAR(255)    NOT NULL,
  path         VARCHAR(1024)   NULL,
  payload      JSON            NULL,
  raw_payload  MEDIUMTEXT      NULL,
  error        TEXT            NOT NULL,
  attempts     INT UNSIGNED    NOT NULL DEFAULT 1,
  first_seen   TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen    TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at  TIMESTAMP(3)    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_replication_errors_event (event_id),
  KEY idx_replication_errors_open (resolved_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
