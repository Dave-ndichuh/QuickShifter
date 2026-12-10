import { randomUUID } from 'node:crypto'
import { and, eq, gt, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgBillingUsageLedger, sgQueueJobs, sgWorkspaceSubscriptions } from '@/lib/db/schema'
import { DomainError } from '@/server/scheduling'
import { stableJson } from '@/server/json'

export async function enqueueAgentRun(input: {
  tenantId: string
  triggerEvent: string
  payload: Record<string, unknown>
  idempotencyKey: string
  initiatedByUserId: string | null
  actorType: 'user' | 'webhook'
  webhookEventId?: string
}) {
  const traceId = randomUUID()
  return db.transaction(async (tx) => {
    const [created] = await tx.insert(sgAgentRuns).values({
      tenantId: input.tenantId,
      triggerEvent: input.triggerEvent,
      state: 'queued',
      idempotencyKey: input.idempotencyKey,
      triggerPayload: input.payload,
      traceId,
      initiatedByUserId: input.initiatedByUserId,
      creditsReserved: 1,
      decisionLog: [{ stage: 'accepted', at: new Date().toISOString(), traceId }],
    }).onConflictDoNothing().returning()

    if (!created) {
      const [existing] = await tx.select().from(sgAgentRuns).where(and(
        eq(sgAgentRuns.tenantId, input.tenantId),
        eq(sgAgentRuns.idempotencyKey, input.idempotencyKey),
      )).limit(1)
      if (!existing) throw new Error('IDEMPOTENCY_LOOKUP_FAILED')
      const payloadMatches = existing.triggerEvent === input.triggerEvent && stableJson(existing.triggerPayload) === stableJson(input.payload)
      if (!payloadMatches) throw new DomainError('CONFLICT', 'This idempotency key was already used for another event.')
      return { run: existing, duplicate: true }
    }

    const [subscription] = await tx.update(sgWorkspaceSubscriptions).set({
      creditsRemaining: sql`${sgWorkspaceSubscriptions.creditsRemaining} - 1`,
      updatedAt: new Date(),
    }).where(and(
      eq(sgWorkspaceSubscriptions.tenantId, input.tenantId),
      eq(sgWorkspaceSubscriptions.status, 'active'),
      gt(sgWorkspaceSubscriptions.creditsRemaining, 0),
    )).returning({ creditsRemaining: sgWorkspaceSubscriptions.creditsRemaining })
    if (!subscription) throw new DomainError('CREDITS_EXHAUSTED', 'No agent run credits remain in this workspace.')

    await tx.insert(sgBillingUsageLedger).values({
      tenantId: input.tenantId,
      agentRunId: created.id,
      idempotencyKey: `agent-credit:${created.id}`,
      entryType: 'reserve',
      creditsDelta: -1,
      spendDeltaCents: 0,
      reference: input.triggerEvent,
      details: { traceId },
    })
    await tx.insert(sgQueueJobs).values({
      tenantId: input.tenantId,
      jobType: 'agent.evaluate',
      payload: { runId: created.id, traceId, ...(input.webhookEventId ? { webhookEventId: input.webhookEventId } : {}) },
      idempotencyKey: `agent-evaluate:${created.id}`,
      status: 'available',
      attempts: 0,
      maxAttempts: 5,
      runAfter: new Date(),
    }).onConflictDoNothing()
    await tx.insert(sgAuditLogs).values({
      tenantId: input.tenantId,
      actorUserId: input.initiatedByUserId,
      actorType: input.actorType,
      action: 'agent.run_queued',
      resourceType: 'agent_run',
      resourceId: created.id,
      runId: created.id,
      traceId,
      eventData: { triggerEvent: input.triggerEvent },
    })
    return { run: created, duplicate: false }
  })
}
