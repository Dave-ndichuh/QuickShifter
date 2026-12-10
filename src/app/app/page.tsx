import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { and, asc, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgDeadLetters, sgQueueJobs, sgSchedulingPolicies, sgShiftAssignments, sgShiftOffers, sgShiftSlots, sgSites, sgTenantMemberships, sgWorkspaceSubscriptions, user } from '@/lib/db/schema'
import { getWorkspaceForUser, getWorkspacesForUser } from '@/server/identity'
import { getWorkspaceMetrics } from '@/server/metrics'
import { localWeekRange } from '@/server/time'
import { Dashboard } from '@/components/dashboard'

export const dynamic = 'force-dynamic'

export default async function AppPage({ searchParams }: { searchParams: Promise<{ tenantId?: string | string[] }> }) {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) redirect('/sign-in')

  const query = await searchParams
  const rawTenantId = Array.isArray(query.tenantId) ? query.tenantId[0] : query.tenantId
  const requestedTenantId = rawTenantId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawTenantId) ? rawTenantId : undefined
  const [requestedWorkspace, workspaces] = await Promise.all([
    requestedTenantId ? getWorkspaceForUser(session.user.id, requestedTenantId) : Promise.resolve(null),
    getWorkspacesForUser(session.user.id),
  ])
  const workspace = requestedWorkspace ?? workspaces[0] ?? null
  if (!workspace) redirect('/onboarding')

  const week = localWeekRange(new Date(), workspace.timezone)
  const canViewOperations = ['owner', 'admin', 'manager'].includes(workspace.role)
  const [slots, members, runs, subscription, sites, policies, auditRows, deadLetterRows, metrics] = await Promise.all([
    db.select().from(sgShiftSlots).where(and(
      eq(sgShiftSlots.tenantId, workspace.tenantId),
      gte(sgShiftSlots.startsAt, week.start),
      lt(sgShiftSlots.startsAt, week.end),
    )).orderBy(asc(sgShiftSlots.startsAt)),
    db.select({ membershipId: sgTenantMemberships.id, userId: sgTenantMemberships.userId, name: user.name, role: sgTenantMemberships.role })
      .from(sgTenantMemberships)
      .innerJoin(user, eq(sgTenantMemberships.userId, user.id))
      .where(and(eq(sgTenantMemberships.tenantId, workspace.tenantId), eq(sgTenantMemberships.active, true))),
    db.select().from(sgAgentRuns).where(eq(sgAgentRuns.tenantId, workspace.tenantId)).orderBy(desc(sgAgentRuns.createdAt)).limit(8),
    db.select().from(sgWorkspaceSubscriptions).where(eq(sgWorkspaceSubscriptions.tenantId, workspace.tenantId)).limit(1),
    db.select({ id: sgSites.id, name: sgSites.name, timezone: sgSites.timezone }).from(sgSites).where(and(
      eq(sgSites.tenantId, workspace.tenantId),
      eq(sgSites.active, true),
    )).orderBy(asc(sgSites.name)),
    db.select().from(sgSchedulingPolicies).where(eq(sgSchedulingPolicies.tenantId, workspace.tenantId)).limit(1),
    canViewOperations ? db.select({ id: sgAuditLogs.id, action: sgAuditLogs.action, resourceType: sgAuditLogs.resourceType, actorType: sgAuditLogs.actorType, createdAt: sgAuditLogs.createdAt }).from(sgAuditLogs).where(eq(sgAuditLogs.tenantId, workspace.tenantId)).orderBy(desc(sgAuditLogs.createdAt)).limit(12) : Promise.resolve([]),
    canViewOperations ? db.select({ id: sgDeadLetters.id, attempts: sgDeadLetters.attempts, failedAt: sgDeadLetters.failedAt, jobType: sgQueueJobs.jobType }).from(sgDeadLetters).innerJoin(sgQueueJobs, eq(sgDeadLetters.queueJobId, sgQueueJobs.id)).where(and(eq(sgDeadLetters.tenantId, workspace.tenantId), isNull(sgDeadLetters.replayedAt))).orderBy(desc(sgDeadLetters.failedAt)).limit(8) : Promise.resolve([]),
    canViewOperations ? getWorkspaceMetrics(workspace.tenantId) : Promise.resolve(null),
  ])

  const assignments = slots.length
    ? await db.select({ slotId: sgShiftAssignments.shiftSlotId, memberId: sgShiftAssignments.membershipId, status: sgShiftAssignments.status, name: user.name })
      .from(sgShiftAssignments)
      .innerJoin(sgTenantMemberships, and(
        eq(sgShiftAssignments.membershipId, sgTenantMemberships.id),
        eq(sgShiftAssignments.tenantId, sgTenantMemberships.tenantId),
      ))
      .innerJoin(user, eq(sgTenantMemberships.userId, user.id))
      .where(and(
        eq(sgShiftAssignments.tenantId, workspace.tenantId),
        eq(sgShiftAssignments.status, 'confirmed'),
        inArray(sgShiftAssignments.shiftSlotId, slots.map((slot) => slot.id)),
      ))
    : []
  const offers = runs.length
    ? await db.select({ runId: sgShiftOffers.agentRunId, id: sgShiftOffers.id, rank: sgShiftOffers.rank, score: sgShiftOffers.score, rationale: sgShiftOffers.rationale, status: sgShiftOffers.status, expiresAt: sgShiftOffers.expiresAt, membershipId: sgShiftOffers.membershipId, memberName: user.name })
      .from(sgShiftOffers)
      .innerJoin(sgTenantMemberships, and(
        eq(sgShiftOffers.membershipId, sgTenantMemberships.id),
        eq(sgShiftOffers.tenantId, sgTenantMemberships.tenantId),
      ))
      .innerJoin(user, eq(sgTenantMemberships.userId, user.id))
      .where(eq(sgShiftOffers.tenantId, workspace.tenantId))
    : []

  return (
    <Dashboard
      user={{ id: session.user.id, name: session.user.name, email: session.user.email }}
      workspace={workspace}
      workspaces={workspaces.map(({ tenantId, name, workspaceType }) => ({ tenantId, name, workspaceType }))}
      auditLogs={auditRows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))}
      deadLetters={deadLetterRows.map((row) => ({ ...row, failedAt: row.failedAt.toISOString() }))}
      metrics={metrics}
      week={{ start: week.start.toISOString(), end: week.end.toISOString(), monday: week.monday }}
      slots={slots.map((slot) => ({
        id: slot.id,
        siteId: slot.siteId,
        siteName: sites.find((site) => site.id === slot.siteId)?.name ?? null,
        title: slot.title,
        kind: slot.kind,
        startsAt: slot.startsAt.toISOString(),
        endsAt: slot.endsAt.toISOString(),
        timezone: slot.workspaceTimezone,
        capacity: slot.capacity,
        filledCount: slot.filledCount,
        status: slot.status,
        requiredSkills: slot.requiredSkills,
        assignments: assignments.filter((assignment) => assignment.slotId === slot.id).map((assignment) => ({ memberId: assignment.memberId, name: assignment.name, status: assignment.status })),
      }))}
      members={members}
      sites={sites}
      policy={{
        automationMode: policies[0]?.automationMode ?? 'suggest_only',
        maxWeeklyHours: Number(policies[0]?.maxWeeklyHours ?? 40),
        maxConsecutiveDays: policies[0]?.maxConsecutiveDays ?? 6,
        minimumRestHours: Number(policies[0]?.minimumRestHours ?? 10),
        overtimeApprovalHours: Number(policies[0]?.overtimeApprovalHours ?? 40),
        spendApprovalCents: policies[0]?.spendApprovalCents ?? 100000,
        defaultBufferMinutes: policies[0]?.defaultBufferMinutes ?? 15,
        soloWeeklyCapacityHours: Number(policies[0]?.soloWeeklyCapacityHours ?? 40),
        requiredCertifications: policies[0]?.requiredCertifications ?? [],
      }}
      runs={runs.map((run) => ({ id: run.id, triggerEvent: run.triggerEvent, state: run.state, createdAt: run.createdAt.toISOString(), decisionLog: run.decisionLog, offers: offers.filter((offer) => offer.runId === run.id).map((offer) => ({ ...offer, expiresAt: offer.expiresAt.toISOString() })) }))}
      subscription={subscription[0] ? { creditsRemaining: subscription[0].creditsRemaining, spendCapCents: subscription[0].spendCapCents, spendUsedCents: subscription[0].spendUsedCents } : null}
    />
  )
}
