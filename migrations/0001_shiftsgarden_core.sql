CREATE TABLE IF NOT EXISTS "user" (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false,
  image text,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "session" (
  id text PRIMARY KEY,
  "expiresAt" timestamp NOT NULL,
  token text NOT NULL UNIQUE,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "account" (
  id text PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp,
  "refreshTokenExpiresAt" timestamp,
  scope text,
  password text,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "verification" (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  "expiresAt" timestamp NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_schema_migrations (
  version integer PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  workspace_type text NOT NULL CHECK (workspace_type IN ('organization_multi_site', 'business_team', 'solo_operator')),
  timezone text NOT NULL DEFAULT 'UTC',
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'manager', 'member')),
  skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  certifications jsonb NOT NULL DEFAULT '[]'::jsonb,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  hourly_rate_cents integer CHECK (hourly_rate_cents IS NULL OR hourly_rate_cents >= 0),
  overtime_multiplier numeric(5,2) NOT NULL DEFAULT 1.50 CHECK (overtime_multiplier >= 1),
  max_weekly_hours numeric(5,2) NOT NULL DEFAULT 40 CHECK (max_weekly_hours > 0),
  max_consecutive_days integer NOT NULL DEFAULT 6 CHECK (max_consecutive_days BETWEEN 1 AND 14),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS sg_scheduling_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE,
  automation_mode text NOT NULL DEFAULT 'suggest_only' CHECK (automation_mode IN ('suggest_only', 'guardrailed_auto', 'approval_required')),
  max_consecutive_days integer NOT NULL DEFAULT 6 CHECK (max_consecutive_days BETWEEN 1 AND 14),
  max_weekly_hours numeric(5,2) NOT NULL DEFAULT 40 CHECK (max_weekly_hours > 0),
  minimum_rest_hours numeric(5,2) NOT NULL DEFAULT 10 CHECK (minimum_rest_hours >= 0),
  overtime_approval_hours numeric(5,2) NOT NULL DEFAULT 40 CHECK (overtime_approval_hours > 0),
  spend_approval_cents integer NOT NULL DEFAULT 100000 CHECK (spend_approval_cents >= 0),
  solo_weekly_capacity_hours numeric(5,2) NOT NULL DEFAULT 40 CHECK (solo_weekly_capacity_hours > 0),
  default_buffer_minutes integer NOT NULL DEFAULT 15 CHECK (default_buffer_minutes >= 0),
  required_certifications jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_shift_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  title text NOT NULL,
  kind text NOT NULL DEFAULT 'fixed' CHECK (kind IN ('fixed', 'split', 'on_call', 'focus_block', 'client_buffer')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  workspace_timezone text NOT NULL,
  capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
  filled_count integer NOT NULL DEFAULT 0 CHECK (filled_count >= 0 AND filled_count <= capacity),
  required_skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_filled', 'filled', 'cancelled', 'completed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by_user_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS sg_agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  trigger_event text NOT NULL CHECK (trigger_event IN ('shift.no_show', 'demand.surge', 'coverage.gap', 'personal.focus_block')),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'evaluating_policy', 'dispatching_offers', 'awaiting_confirmation', 'pending_approval', 'committed', 'escalated', 'failed', 'cancelled')),
  idempotency_key text NOT NULL,
  trigger_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  spend_cap_cents integer NOT NULL DEFAULT 0 CHECK (spend_cap_cents >= 0),
  credits_reserved integer NOT NULL DEFAULT 0 CHECK (credits_reserved >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  trace_id text NOT NULL,
  initiated_by_user_id text,
  approval_required boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_shift_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_run_id uuid NOT NULL,
  shift_slot_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  rank integer NOT NULL CHECK (rank > 0),
  score numeric(6,3) NOT NULL DEFAULT 0,
  rationale jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'declined', 'expired', 'cancelled')),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_run_id, membership_id)
);

CREATE TABLE IF NOT EXISTS sg_shift_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  shift_slot_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('manual', 'agent', 'claim', 'swap')),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('held', 'confirmed', 'cancelled')),
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, shift_slot_id, membership_id)
);

CREATE TABLE IF NOT EXISTS sg_shift_swap_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  target_membership_id uuid,
  target_shift_slot_id uuid,
  request_type text NOT NULL CHECK (request_type IN ('swap', 'claim')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  idempotency_key text NOT NULL,
  decided_by_user_id text,
  decision_reason text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  actor_user_id text,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'system', 'webhook')),
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  run_id uuid,
  trace_id text NOT NULL,
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_workspace_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE,
  plan text NOT NULL DEFAULT 'baseline' CHECK (plan IN ('baseline', 'team', 'growth')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'cancelled')),
  monthly_run_credits integer NOT NULL DEFAULT 10 CHECK (monthly_run_credits >= 0),
  credits_remaining integer NOT NULL DEFAULT 10 CHECK (credits_remaining >= 0),
  spend_cap_cents integer NOT NULL DEFAULT 0 CHECK (spend_cap_cents >= 0),
  spend_used_cents integer NOT NULL DEFAULT 0 CHECK (spend_used_cents >= 0),
  period_starts_at timestamptz NOT NULL DEFAULT date_trunc('month', now()),
  period_ends_at timestamptz NOT NULL DEFAULT (date_trunc('month', now()) + interval '1 month'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sg_billing_usage_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_run_id uuid,
  idempotency_key text NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('grant', 'reserve', 'charge', 'refund', 'adjustment')),
  credits_delta integer NOT NULL,
  spend_delta_cents integer NOT NULL DEFAULT 0,
  reference text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  operation text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  response_status integer,
  response_body jsonb,
  state text NOT NULL DEFAULT 'in_progress' CHECK (state IN ('in_progress', 'completed', 'failed')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_webhook_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  provider text NOT NULL,
  encrypted_secret text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS sg_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  external_event_id text NOT NULL,
  event_type text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'queued', 'processed', 'rejected', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  signature_valid boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_queue_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  job_type text NOT NULL,
  payload jsonb NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'leased', 'completed', 'dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  locked_by text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS sg_dead_letters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  queue_job_id uuid NOT NULL UNIQUE,
  payload jsonb NOT NULL,
  last_error text NOT NULL,
  attempts integer NOT NULL CHECK (attempts >= 1),
  failed_at timestamptz NOT NULL DEFAULT now(),
  replayed_at timestamptz
);

CREATE INDEX IF NOT EXISTS sg_session_user_idx ON "session"("userId");
CREATE INDEX IF NOT EXISTS sg_account_user_idx ON "account"("userId");
CREATE INDEX IF NOT EXISTS sg_memberships_user_active_idx ON sg_tenant_memberships(user_id, active);
CREATE INDEX IF NOT EXISTS sg_shift_slots_tenant_status_start_idx ON sg_shift_slots(tenant_id, status, starts_at);
CREATE INDEX IF NOT EXISTS sg_shift_assignments_tenant_member_slot_idx ON sg_shift_assignments(tenant_id, membership_id, shift_slot_id);
CREATE INDEX IF NOT EXISTS sg_agent_runs_tenant_state_created_idx ON sg_agent_runs(tenant_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS sg_shift_offers_tenant_status_expiry_idx ON sg_shift_offers(tenant_id, status, expires_at);
CREATE INDEX IF NOT EXISTS sg_audit_logs_tenant_created_idx ON sg_audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sg_webhook_events_tenant_status_received_idx ON sg_webhook_events(tenant_id, status, received_at DESC);
CREATE INDEX IF NOT EXISTS sg_queue_jobs_claim_idx ON sg_queue_jobs(status, run_after, locked_until) WHERE status = 'available';
CREATE INDEX IF NOT EXISTS sg_dead_letters_tenant_failed_idx ON sg_dead_letters(tenant_id, failed_at DESC);

CREATE OR REPLACE FUNCTION sg_reject_audit_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$ BEGIN RAISE EXCEPTION 'audit logs are append-only'; END; $$;

DROP TRIGGER IF EXISTS sg_audit_logs_append_only ON sg_audit_logs;
CREATE TRIGGER sg_audit_logs_append_only
BEFORE UPDATE OR DELETE ON sg_audit_logs
FOR EACH ROW EXECUTE FUNCTION sg_reject_audit_mutation();

INSERT INTO sg_schema_migrations (version, name)
VALUES (1, 'shiftsgarden_core')
ON CONFLICT (version) DO NOTHING;
