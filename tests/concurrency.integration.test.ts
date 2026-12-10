import { and, eq } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

const testDatabaseUrl = process.env.SHIFTSG_TEST_DATABASE_URL
let closePool: (() => Promise<void>) | undefined

describe.skipIf(!testDatabaseUrl)('PostgreSQL concurrent shift claims', () => {
  it('allows no more assignments than the shift capacity', async () => {
    vi.stubEnv('NEON_DATABASE_URL', testDatabaseUrl!)
    vi.stubEnv('POSTGRES_URL', '')

    const [{ db, pool }, { commitAssignment }, schema] = await Promise.all([
      import('@/lib/db'),
      import('@/server/scheduling'),
      import('@/lib/db/schema'),
    ])
    closePool = () => pool.end()

    const suffix = crypto.randomUUID()
    const [tenant] = await db.insert(schema.sgTenants).values({
      name: `Concurrency test ${suffix}`,
      slug: `concurrency-${suffix}`,
      workspaceType: 'business_team',
      timezone: 'UTC',
      createdByUserId: `test-${suffix}`,
    }).returning()
    await db.insert(schema.sgSchedulingPolicies).values({ tenantId: tenant.id })
    const memberships = await db.insert(schema.sgTenantMemberships).values([
      { tenantId: tenant.id, userId: `member-a-${suffix}`, role: 'member' },
      { tenantId: tenant.id, userId: `member-b-${suffix}`, role: 'member' },
    ]).returning()
    const startsAt = new Date(Date.now() + 72 * 60 * 60 * 1000)
    const endsAt = new Date(startsAt.getTime() + 4 * 60 * 60 * 1000)
    const [slot] = await db.insert(schema.sgShiftSlots).values({
      tenantId: tenant.id,
      title: `Capacity one ${suffix}`,
      kind: 'fixed',
      startsAt,
      endsAt,
      workspaceTimezone: 'UTC',
      capacity: 1,
      filledCount: 0,
      requiredSkills: [],
      status: 'open',
      version: 1,
      createdByUserId: `test-${suffix}`,
    }).returning()

    const attempts = await Promise.allSettled(memberships.map((membership) => commitAssignment({
      tenantId: tenant.id,
      shiftSlotId: slot.id,
      membershipId: membership.id,
      actorUserId: `test-${suffix}`,
      source: 'claim',
    })))
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    const assignments = await db.select().from(schema.sgShiftAssignments).where(eq(schema.sgShiftAssignments.shiftSlotId, slot.id))
    expect(assignments).toHaveLength(1)
    const conflicts = await db.select().from(schema.sgAuditLogs).where(and(
      eq(schema.sgAuditLogs.tenantId, tenant.id),
      eq(schema.sgAuditLogs.action, 'shift.assignment_conflict_prevented'),
      eq(schema.sgAuditLogs.resourceId, slot.id),
    ))
    expect(conflicts).toHaveLength(1)
  }, 30_000)

  it('isolates memberships and deduplicates concurrent event retries', async () => {
    vi.stubEnv('NEON_DATABASE_URL', testDatabaseUrl!)
    vi.stubEnv('POSTGRES_URL', '')

    const [{ db }, { enqueueAgentRun }, { requireWorkspaceRole }, schema] = await Promise.all([
      import('@/lib/db'),
      import('@/server/create-run'),
      import('@/server/identity'),
      import('@/lib/db/schema'),
    ])

    const suffix = crypto.randomUUID()
    const [tenant] = await db.insert(schema.sgTenants).values({
      name: `Isolation test ${suffix}`,
      slug: `isolation-${suffix}`,
      workspaceType: 'business_team',
      timezone: 'UTC',
      createdByUserId: `owner-${suffix}`,
    }).returning()
    const [otherTenant] = await db.insert(schema.sgTenants).values({
      name: `Other tenant ${suffix}`,
      slug: `other-${suffix}`,
      workspaceType: 'business_team',
      timezone: 'UTC',
      createdByUserId: `other-${suffix}`,
    }).returning()
    await db.insert(schema.sgTenantMemberships).values({ tenantId: tenant.id, userId: `owner-${suffix}`, role: 'owner' })
    const now = new Date()
    const periodStartsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const periodEndsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    await db.insert(schema.sgWorkspaceSubscriptions).values({ tenantId: tenant.id, monthlyRunCredits: 10, creditsRemaining: 10, periodStartsAt, periodEndsAt })
    await db.insert(schema.sgWorkspaceSubscriptions).values({ tenantId: otherTenant.id, monthlyRunCredits: 10, creditsRemaining: 10, periodStartsAt, periodEndsAt })

    await expect(requireWorkspaceRole(`owner-${suffix}`, tenant.id, ['owner'])).resolves.toMatchObject({ tenantId: tenant.id })
    await expect(requireWorkspaceRole(`owner-${suffix}`, otherTenant.id, ['owner'])).rejects.toThrow('FORBIDDEN')

    const idempotencyKey = `webhook-retry-${suffix}`
    const results = await Promise.all([1, 2].map(() => enqueueAgentRun({
      tenantId: tenant.id,
      triggerEvent: 'coverage.gap',
      payload: { source: 'test-pos', eventId: suffix },
      idempotencyKey,
      initiatedByUserId: null,
      actorType: 'webhook',
    })))
    expect(new Set(results.map((result) => result.run.id)).size).toBe(1)
    expect(results.filter((result) => result.duplicate)).toHaveLength(1)

    const [runs, jobs, ledger, subscriptions] = await Promise.all([
      db.select().from(schema.sgAgentRuns).where(and(eq(schema.sgAgentRuns.tenantId, tenant.id), eq(schema.sgAgentRuns.idempotencyKey, idempotencyKey))),
      db.select().from(schema.sgQueueJobs).where(eq(schema.sgQueueJobs.tenantId, tenant.id)),
      db.select().from(schema.sgBillingUsageLedger).where(eq(schema.sgBillingUsageLedger.tenantId, tenant.id)),
      db.select().from(schema.sgWorkspaceSubscriptions).where(eq(schema.sgWorkspaceSubscriptions.tenantId, tenant.id)),
    ])
    expect(runs).toHaveLength(1)
    expect(jobs).toHaveLength(1)
    expect(ledger.filter((entry) => entry.entryType === 'reserve')).toHaveLength(1)
    expect(subscriptions[0]?.creditsRemaining).toBe(9)
  }, 30_000)
})

afterAll(async () => {
  await closePool?.()
  vi.unstubAllEnvs()
})
