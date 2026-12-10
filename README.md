# ShiftsGarden

ShiftsGarden is a multi-tenant shift scheduling app for multi-site organizations, teams, and solo operators. The Next.js modular monolith handles auth and workspace APIs; a separate TypeScript worker evaluates queued events. PostgreSQL is the durable queue, so local development needs no Redis service. Tenant-scoped queries are enforced in application services and all assignment commits lock/version-check the shift row.

## Requirements

- Node.js 24 and npm
- Docker Engine with Docker Compose (local full-stack mode)
- A Neon PostgreSQL connection for Vercel or direct local mode

## Local development with Docker

1. Copy `.env.example` to `.env`.
2. Set `LOCAL_POSTGRES_PASSWORD` to an alphanumeric local-only password and set `BETTER_AUTH_SECRET` to a random value of at least 32 characters. Keep `.env` private.
3. Start the app, PostgreSQL, migrations, and worker:

```sh
docker compose up --build
```

Open `http://localhost:3000`. The database is persisted in the `shiftsgarden-postgres` volume. Stop the stack with `docker compose down`; add `-v` only when you intentionally want to erase the local database.

## Local development with Neon

Set `NEON_DATABASE_URL` to the pooled connection string and `BETTER_AUTH_SECRET` in `.env` (or the project environment), then run:

```sh
npm ci
npm run db:migrate
npm run dev
```

In another terminal, start the worker; it loads `.env` and `.env.development.local` when present:

```sh
npm run worker
```

The worker exposes `/healthz` on `WORKER_HEALTH_PORT` (default `3001`). Do not point the worker at production while experimenting: it will process queued work. The web app readiness endpoint is `GET /api/health` and checks the database connection.

## Database migrations

Migrations are versioned in `migrations/` and tracked in `sg_schema_migrations`. `npm run db:migrate` applies unapplied migrations using `NEON_DATABASE_URL` or `POSTGRES_URL`. Run migrations once as a release step before deploying an app or worker version that depends on them. Keep schema changes additive; use an expand/migrate/contract sequence for breaking changes.

## Verification

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

The PostgreSQL concurrency test is skipped unless `SHIFTSG_TEST_DATABASE_URL` points to an isolated disposable database with the migrations applied. It launches simultaneous claims against a capacity-one shift and asserts only one assignment commits. Never point that variable at production.

The linked Vercel project provides automatic preview deployments for branch changes and production deployments from its configured production branch. The `npm run build` command runs lint, typecheck, and tests before creating the production bundle, so a failed check blocks that deployment. The build-only database/auth values in the Docker build stage are placeholders for compilation; they are not runtime credentials and do not connect to a database.

## Deployment

1. Provision PostgreSQL (Neon is used by this project) and set `NEON_DATABASE_URL` and `BETTER_AUTH_SECRET` in the deployment environment. Configure `BETTER_AUTH_URL` and exact `BETTER_AUTH_TRUSTED_ORIGINS` only when using a custom canonical domain or additional origins.
2. Run `npm ci`, then `npm run db:migrate` as a one-time release job against the target database.
3. Deploy the Next.js app with `npm run build` / `npm run start` (or deploy the repository to Vercel).
4. Run `npm run worker` in a separate always-on Node service/container with the same database and auth environment. Do not run the long-lived worker inside a serverless request function.
5. Verify `GET /api/health`, worker `GET /healthz`, sign-in, and a test event in a non-production workspace before enabling production webhooks.

For a container build, `docker build -t shiftsgarden .` creates the production image. Run the web process with `docker run --env-file .env -p 3000:3000 shiftsgarden`; run migrations and the worker as separate one-off/long-lived containers using the same image, for example `docker run --rm --env-file .env shiftsgarden npm run db:migrate` and `docker run --env-file .env -p 3001:3001 shiftsgarden npm run worker`.

## Webhook contract

Workspace admins can create a POS webhook secret in the app. The secret is shown once and encrypted at rest. Send a `POST` to the displayed tenant endpoint with `x-shiftsgarden-timestamp` (Unix seconds), `x-shiftsgarden-signature` (hex HMAC-SHA256 of `timestamp + "." + the exact raw request body`), and a unique external event ID in the JSON payload. Requests are timestamp-checked, rate-limited, and idempotent; the handler enqueues work and returns without waiting for agent evaluation.

## Operations and rollback

The worker emits structured JSON logs for job start, retry, completion, dead-lettering, and offer expiry. Retry delays are bounded with jitter; exhausted jobs are recorded in `sg_dead_letters`, and failed run credits are refunded idempotently. Managers can replay eligible dead-lettered agent events from the Operations panel; replay creates a new idempotent agent run and consumes one credit. Investigate database readiness, worker `/healthz`, queue age, first-offer latency, blocked assignment conflicts, and dead-letter depth when events stop progressing. Outbound calendar/email adapters are not enabled yet; do not assume external notifications were sent.

For an application regression, route traffic back to the previous successful Vercel deployment (or redeploy the prior container image), then inspect worker logs and pause the worker if it is producing harmful repeated actions. Prefer a forward-fix for database changes. Restore a database backup only for confirmed data corruption after assessing the data loss window; do not roll back destructive DDL blindly. Keep schema migrations backward-compatible with the currently deployed app and worker during rollout.
