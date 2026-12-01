# Deploying on Google Cloud

Assumes an existing Firebase project with Firestore, a Cloud SQL for MySQL 8 instance, and the
`gcloud` and `firebase` CLIs. Replace the values below.

```bash
PROJECT=my-project
REGION=europe-west1                      # region of the Firestore database and of Cloud SQL
INSTANCE=$PROJECT:$REGION:my-mysql       # Cloud SQL connection name
PROJECT_NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
PUBSUB_AGENT=service-$PROJECT_NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com
gcloud config set project $PROJECT
```

## 1. Database

Create a dedicated MySQL user with rights on the replicated tables only, then load the schema:

```sql
CREATE USER 'replication'@'%' IDENTIFIED BY '…';
GRANT SELECT, INSERT, UPDATE ON app.customers TO 'replication'@'%';
GRANT SELECT, INSERT, UPDATE ON app.orders TO 'replication'@'%';
GRANT SELECT, INSERT, UPDATE ON app.replication_errors TO 'replication'@'%';
```

No `DELETE` grant: deletes are tombstones.

```bash
printf %s 'the-password' | gcloud secrets create mysql-replication-password --data-file=-
```

## 2. Topics

```bash
gcloud pubsub topics create firestore-changes
gcloud pubsub topics create firestore-changes-dlq
# Keeps dead-lettered messages for inspection
gcloud pubsub subscriptions create firestore-changes-dlq-hold \
  --topic firestore-changes-dlq --message-retention-duration 7d
```

## 3. Consumer on Cloud Run

```bash
gcloud iam service-accounts create replication-consumer
SA_CONSUMER=replication-consumer@$PROJECT.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $PROJECT --member serviceAccount:$SA_CONSUMER --role roles/cloudsql.client
gcloud secrets add-iam-policy-binding mysql-replication-password \
  --member serviceAccount:$SA_CONSUMER --role roles/secretmanager.secretAccessor

gcloud run deploy replication-consumer --source . --region $REGION \
  --no-allow-unauthenticated \
  --service-account $SA_CONSUMER \
  --add-cloudsql-instances $INSTANCE \
  --set-env-vars MYSQL_SOCKET_PATH=/cloudsql/$INSTANCE,MYSQL_USER=replication,MYSQL_DATABASE=app,MYSQL_POOL_SIZE=5 \
  --set-secrets MYSQL_PASSWORD=mysql-replication-password:latest \
  --max-instances 10 --concurrency 20 --memory 512Mi
```

`--max-instances × MYSQL_POOL_SIZE` (50 here) must stay well below the instance's `max_connections`.

## 4. Authenticated push subscription

```bash
gcloud iam service-accounts create pubsub-push
SA_PUSH=pubsub-push@$PROJECT.iam.gserviceaccount.com
gcloud run services add-iam-policy-binding replication-consumer --region $REGION \
  --member serviceAccount:$SA_PUSH --role roles/run.invoker

URL=$(gcloud run services describe replication-consumer --region $REGION --format='value(status.url)')
gcloud pubsub subscriptions create firestore-changes-consumer \
  --topic firestore-changes \
  --push-endpoint "$URL/pubsub" \
  --push-auth-service-account $SA_PUSH \
  --ack-deadline 60 \
  --min-retry-delay 10s --max-retry-delay 600s \
  --dead-letter-topic firestore-changes-dlq --max-delivery-attempts 10

# Dead-lettering is done by the Pub/Sub service agent, which needs these two roles:
gcloud pubsub topics add-iam-policy-binding firestore-changes-dlq \
  --member serviceAccount:$PUBSUB_AGENT --role roles/pubsub.publisher
gcloud pubsub subscriptions add-iam-policy-binding firestore-changes-consumer \
  --member serviceAccount:$PUBSUB_AGENT --role roles/pubsub.subscriber
```

Only Pub/Sub (through `$SA_PUSH`) can call the service; `/replay-errors` is reached with your own
identity: `curl -X POST -H "Authorization: Bearer $(gcloud auth print-identity-token)" $URL/replay-errors`.

## 5. Firestore triggers

The triggers declare two deployment parameters (`defineString` in `packages/functions/src/index.ts`):

| Parameter           | Default             | Meaning                                                        |
| ------------------- | ------------------- | -------------------------------------------------------------- |
| `FUNCTIONS_REGION`  | none (required)     | Region of the triggers: the location of the Firestore database |
| `REPLICATION_TOPIC` | `firestore-changes` | Topic the changes are published to                             |

The CLI reads them from `packages/functions/.env`, then from `.env.<projectId>` (or `.env.<alias>`),
so each environment can have its own file:

```bash
cat > packages/functions/.env.$PROJECT <<EOT
FUNCTIONS_REGION=$REGION
REPLICATION_TOPIC=firestore-changes
EOT
firebase deploy --only functions:replication
```

A missing `FUNCTIONS_REGION` is prompted for when deploying from a terminal, and fails the
deployment in CI: there is no silent default region. These files hold no secret, but they are
git-ignored like every `.env.*` file.

The functions' runtime service account needs `roles/pubsub.publisher` on `firestore-changes`.

## 6. Initial load

```bash
gcloud auth application-default login
MYSQL_URL=… npm run backfill -- "customers/{customerId}"
MYSQL_URL=… npm run backfill -- "customers/{customerId}/orders/{orderId}"
```

Run it after the triggers are live: changes made during the backfill are covered by the triggers,
and versions sort out which write wins. Documents that cannot be mapped are parked in
`replication_errors` (the run goes on); fix the cause, then `npm run replay-errors`.

## What to monitor

- **Dead-letter topic**: `firestore-changes-dlq-hold` should stay empty (alert on undelivered messages).
- **Open errors**: `SELECT COUNT(*) FROM replication_errors WHERE resolved_at IS NULL`. Entries
  with `payload IS NULL` (message that was not JSON, only `raw_payload` kept) cannot be replayed:
  inspect them, then set `resolved_at` by hand.
- **Replication lag** (commit in Firestore → row written):
  ```sql
  SELECT MAX(TIMESTAMPDIFF(MICROSECOND, FROM_UNIXTIME(_version / 1e6), _synced_at)) / 1e6 AS max_lag_s
  FROM orders WHERE _synced_at > NOW() - INTERVAL 5 MINUTE;
  ```
- **Logs**: every event logs its `outcome` (`inserted`, `updated`, `stale`, `ignored`): a log-based
  metric on `stale` shows how often Pub/Sub redelivers or reorders.
