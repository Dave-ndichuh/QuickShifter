import { and, eq, gte, lte, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgDeadLetters, sgQueueJobs, sgShiftOffers } from '@/lib/db/schema'

export async function getWorkspaceMetrics(tenantId: string) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const now = new Date()
  const firstOffers = db.select({
    tenantId: sgShiftOffers.tenantId,
    runId: sgShiftOffers.agentRunId,
    firstOfferAt: sql<Date>`min(${sgShiftOffers.createdAt})`.as('first_offer_at'),
  }).from(sgShiftOffers).groupBy(sgShiftOffers.tenantId, sgShiftOffers.agentRunId).as('first_offers')

  const [queue, deadLetters, conflicts, latency] = await Promise.all([
    db.select({
      pendingJobs: sql<number>`count(*)::int`,
      oldestQueueAgeSeconds: sql<number>`coalesce(extract(epoch from (now() - min(${sgQueueJobs.createdAt})))::int, 0)`,
    }).from(sgQueueJobs).where(and(
      eq(sgQueueJobs.tenantId, tenantId),
      eq(sgQueueJobs.status, 'available'),
      lte(sgQueueJobs.runAfter, now),
    )),
    db.select({ count: sql<number>`count(*)::int` }).from(sgDeadLetters).where(and(
      eq(sgDeadLetters.tenantId, tenantId),
      sql`${sgDeadLetters.replayedAt} is null`,
    )),
    db.select({ count: sql<number>`count(*)::int` }).from(sgAuditLogs).where(and(
      eq(sgAuditLogs.tenantId, tenantId),
      eq(sgAuditLogs.action, 'shift.assignment_conflict_prevented'),
      gte(sgAuditLogs.createdAt, since),
    )),
    db.select({
      averageFirstOfferMs: sql<number>`coalesce(avg(extract(epoch from (${firstOffers.firstOfferAt} - ${sgAgentRuns.createdAt})) * 1000), 0)::int`,
      measuredRuns: sql<number>`count(*)::int`,
    }).from(firstOffers).innerJoin(sgAgentRuns, and(
      eq(firstOffers.runId, sgAgentRuns.id),
      eq(firstOffers.tenantId, sgAgentRuns.tenantId),
    )).where(and(
      eq(sgAgentRuns.tenantId, tenantId),
      gte(sgAgentRuns.createdAt, since),
    )),
  ])

  return {
    pendingJobs: Number(queue[0]?.pendingJobs ?? 0),
    oldestQueueAgeSeconds: Number(queue[0]?.oldestQueueAgeSeconds ?? 0),
    deadLetterDepth: Number(deadLetters[0]?.count ?? 0),
    blockedAssignmentConflicts: Number(conflicts[0]?.count ?? 0),
    averageFirstOfferMs: Number(latency[0]?.averageFirstOfferMs ?? 0),
    measuredRuns: Number(latency[0]?.measuredRuns ?? 0),
  }
}
