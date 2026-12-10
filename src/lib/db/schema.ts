import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const localTimestamp = (name: string) => timestamp(name, { mode: 'date' })

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: localTimestamp('createdAt').notNull().defaultNow(),
  updatedAt: localTimestamp('updatedAt').notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: localTimestamp('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: localTimestamp('createdAt').notNull().defaultNow(),
  updatedAt: localTimestamp('updatedAt').notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId').notNull().references(() => user.id, { onDelete: 'cascade' }),
}, (table) => [index('sg_session_user_idx').on(table.userId)])

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: localTimestamp('accessTokenExpiresAt'),
  refreshTokenExpiresAt: localTimestamp('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  createdAt: localTimestamp('createdAt').notNull().defaultNow(),
  updatedAt: localTimestamp('updatedAt').notNull().defaultNow(),
}, (table) => [index('sg_account_user_idx').on(table.userId)])

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: localTimestamp('expiresAt').notNull(),
  createdAt: localTimestamp('createdAt').defaultNow(),
  updatedAt: localTimestamp('updatedAt').defaultNow(),
})

export const sgSchemaMigrations = pgTable('sg_schema_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: instant('applied_at').notNull().defaultNow(),
})

export const sgTenants = pgTable('sg_tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  workspaceType: text('workspace_type').notNull(),
  timezone: text('timezone').notNull().default('UTC'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_tenants_slug_unique_idx').on(table.slug)])

export const sgSites = pgTable('sg_sites', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  timezone: text('timezone').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_sites_tenant_slug_unique_idx').on(table.tenantId, table.slug), index('sg_sites_tenant_active_idx').on(table.tenantId, table.active)])

export const sgTenantMemberships = pgTable('sg_tenant_memberships', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  userId: text('user_id').notNull(),
  role: text('role').notNull(),
  skills: jsonb('skills').$type<string[]>().notNull().default([]),
  certifications: jsonb('certifications').$type<string[]>().notNull().default([]),
  preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
  hourlyRateCents: integer('hourly_rate_cents'),
  overtimeMultiplier: numeric('overtime_multiplier', { precision: 5, scale: 2 }).notNull().default('1.50'),
  maxWeeklyHours: numeric('max_weekly_hours', { precision: 5, scale: 2 }).notNull().default('40'),
  maxConsecutiveDays: integer('max_consecutive_days').notNull().default(6),
  active: boolean('active').notNull().default(true),
  createdAt: instant('created_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('sg_memberships_tenant_user_unique_idx').on(table.tenantId, table.userId),
  index('sg_memberships_user_active_idx').on(table.userId, table.active),
])

export const sgSchedulingPolicies = pgTable('sg_scheduling_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  automationMode: text('automation_mode').notNull().default('suggest_only'),
  maxConsecutiveDays: integer('max_consecutive_days').notNull().default(6),
  maxWeeklyHours: numeric('max_weekly_hours', { precision: 5, scale: 2 }).notNull().default('40'),
  minimumRestHours: numeric('minimum_rest_hours', { precision: 5, scale: 2 }).notNull().default('10'),
  overtimeApprovalHours: numeric('overtime_approval_hours', { precision: 5, scale: 2 }).notNull().default('40'),
  spendApprovalCents: integer('spend_approval_cents').notNull().default(100000),
  soloWeeklyCapacityHours: numeric('solo_weekly_capacity_hours', { precision: 5, scale: 2 }).notNull().default('40'),
  defaultBufferMinutes: integer('default_buffer_minutes').notNull().default(15),
  requiredCertifications: jsonb('required_certifications').$type<string[]>().notNull().default([]),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_policy_tenant_unique_idx').on(table.tenantId)])

export const sgShiftSlots = pgTable('sg_shift_slots', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id'),
  title: text('title').notNull(),
  kind: text('kind').notNull().default('fixed'),
  startsAt: instant('starts_at').notNull(),
  endsAt: instant('ends_at').notNull(),
  workspaceTimezone: text('workspace_timezone').notNull(),
  capacity: integer('capacity').notNull().default(1),
  filledCount: integer('filled_count').notNull().default(0),
  requiredSkills: jsonb('required_skills').$type<string[]>().notNull().default([]),
  status: text('status').notNull().default('open'),
  version: integer('version').notNull().default(1),
  createdByUserId: text('created_by_user_id').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [index('sg_shift_slots_tenant_status_start_idx').on(table.tenantId, table.status, table.startsAt)])

export const sgAgentRuns = pgTable('sg_agent_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  triggerEvent: text('trigger_event').notNull(),
  state: text('state').notNull().default('queued'),
  idempotencyKey: text('idempotency_key').notNull(),
  triggerPayload: jsonb('trigger_payload').$type<Record<string, unknown>>().notNull().default({}),
  decisionLog: jsonb('decision_log').$type<Record<string, unknown>[]>().notNull().default([]),
  spendCapCents: integer('spend_cap_cents').notNull().default(0),
  creditsReserved: integer('credits_reserved').notNull().default(0),
  attemptCount: integer('attempt_count').notNull().default(0),
  traceId: text('trace_id').notNull(),
  initiatedByUserId: text('initiated_by_user_id'),
  approvalRequired: boolean('approval_required').notNull().default(false),
  expiresAt: instant('expires_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('sg_agent_runs_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey),
  index('sg_agent_runs_tenant_state_created_idx').on(table.tenantId, table.state, table.createdAt),
])

export const sgShiftOffers = pgTable('sg_shift_offers', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  agentRunId: uuid('agent_run_id').notNull(),
  shiftSlotId: uuid('shift_slot_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  rank: integer('rank').notNull(),
  score: numeric('score', { precision: 6, scale: 3 }).notNull().default('0'),
  rationale: jsonb('rationale').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').notNull().default('offered'),
  expiresAt: instant('expires_at').notNull(),
  respondedAt: instant('responded_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('sg_shift_offers_run_member_unique_idx').on(table.agentRunId, table.membershipId),
  index('sg_shift_offers_tenant_status_expiry_idx').on(table.tenantId, table.status, table.expiresAt),
])

export const sgShiftAssignments = pgTable('sg_shift_assignments', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  shiftSlotId: uuid('shift_slot_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  source: text('source').notNull(),
  status: text('status').notNull().default('confirmed'),
  createdByUserId: text('created_by_user_id'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('sg_shift_assignments_tenant_slot_member_unique_idx').on(table.tenantId, table.shiftSlotId, table.membershipId),
  index('sg_shift_assignments_tenant_member_slot_idx').on(table.tenantId, table.membershipId, table.shiftSlotId),
])

export const sgShiftSwapRequests = pgTable('sg_shift_swap_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assignmentId: uuid('assignment_id').notNull(),
  targetMembershipId: uuid('target_membership_id'),
  targetShiftSlotId: uuid('target_shift_slot_id'),
  requestType: text('request_type').notNull(),
  status: text('status').notNull().default('pending'),
  idempotencyKey: text('idempotency_key').notNull(),
  decidedByUserId: text('decided_by_user_id'),
  decisionReason: text('decision_reason'),
  expiresAt: instant('expires_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_shift_swap_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey)])

export const sgAuditLogs = pgTable('sg_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  actorUserId: text('actor_user_id'),
  actorType: text('actor_type').notNull(),
  action: text('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: text('resource_id'),
  runId: uuid('run_id'),
  traceId: text('trace_id').notNull(),
  eventData: jsonb('event_data').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: instant('created_at').notNull().defaultNow(),
}, (table) => [index('sg_audit_logs_tenant_created_idx').on(table.tenantId, table.createdAt)])

export const sgWorkspaceSubscriptions = pgTable('sg_workspace_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  plan: text('plan').notNull().default('baseline'),
  status: text('status').notNull().default('active'),
  monthlyRunCredits: integer('monthly_run_credits').notNull().default(10),
  creditsRemaining: integer('credits_remaining').notNull().default(10),
  spendCapCents: integer('spend_cap_cents').notNull().default(0),
  spendUsedCents: integer('spend_used_cents').notNull().default(0),
  periodStartsAt: instant('period_starts_at').notNull(),
  periodEndsAt: instant('period_ends_at').notNull(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_subscriptions_tenant_unique_idx').on(table.tenantId)])

export const sgBillingUsageLedger = pgTable('sg_billing_usage_ledger', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  agentRunId: uuid('agent_run_id'),
  idempotencyKey: text('idempotency_key').notNull(),
  entryType: text('entry_type').notNull(),
  creditsDelta: integer('credits_delta').notNull(),
  spendDeltaCents: integer('spend_delta_cents').notNull().default(0),
  reference: text('reference'),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: instant('created_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_billing_ledger_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey)])

export const sgIdempotencyKeys = pgTable('sg_idempotency_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  requestHash: text('request_hash').notNull(),
  responseStatus: integer('response_status'),
  responseBody: jsonb('response_body').$type<Record<string, unknown>>(),
  state: text('state').notNull().default('in_progress'),
  expiresAt: instant('expires_at').notNull(),
  createdAt: instant('created_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_idempotency_tenant_operation_key_idx').on(table.tenantId, table.operation, table.idempotencyKey)])

export const sgWebhookCredentials = pgTable('sg_webhook_credentials', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  provider: text('provider').notNull(),
  encryptedSecret: text('encrypted_secret').notNull(),
  keyVersion: integer('key_version').notNull().default(1),
  createdAt: instant('created_at').notNull().defaultNow(),
  revokedAt: instant('revoked_at'),
})

export const sgWebhookEvents = pgTable('sg_webhook_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  externalEventId: text('external_event_id').notNull(),
  eventType: text('event_type').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  status: text('status').notNull().default('received'),
  attempts: integer('attempts').notNull().default(0),
  signatureValid: boolean('signature_valid').notNull().default(false),
  receivedAt: instant('received_at').notNull().defaultNow(),
  processedAt: instant('processed_at'),
}, (table) => [
  uniqueIndex('sg_webhook_events_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey),
  index('sg_webhook_events_tenant_status_received_idx').on(table.tenantId, table.status, table.receivedAt),
])

export const sgQueueJobs = pgTable('sg_queue_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  jobType: text('job_type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').notNull().default('available'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  runAfter: instant('run_after').notNull().defaultNow(),
  lockedUntil: instant('locked_until'),
  lockedBy: text('locked_by'),
  lastError: text('last_error'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('sg_queue_jobs_tenant_idempotency_idx').on(table.tenantId, table.idempotencyKey),
  index('sg_queue_jobs_claim_idx').on(table.status, table.runAfter, table.lockedUntil),
])

export const sgDeadLetters = pgTable('sg_dead_letters', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  queueJobId: uuid('queue_job_id').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  lastError: text('last_error').notNull(),
  attempts: integer('attempts').notNull(),
  failedAt: instant('failed_at').notNull().defaultNow(),
  replayedAt: instant('replayed_at'),
}, (table) => [uniqueIndex('sg_dead_letters_job_unique_idx').on(table.queueJobId), index('sg_dead_letters_tenant_failed_idx').on(table.tenantId, table.failedAt)])

export const sgRateLimitBuckets = pgTable('sg_rate_limit_buckets', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  bucketKey: text('bucket_key').notNull(),
  windowStart: instant('window_start').notNull(),
  requestCount: integer('request_count').notNull().default(1),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (table) => [uniqueIndex('sg_rate_limit_tenant_key_unique_idx').on(table.tenantId, table.bucketKey)])
