import { generateText } from 'ai'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgBillingUsageLedger, sgWorkspaceSubscriptions } from '@/lib/db/schema'

const MODEL = 'openai/gpt-5.4-mini'
const MAX_OUTPUT_TOKENS = 80
const MAX_SUMMARY_COST_CENTS = 1

async function reserveSummaryBudget(tenantId: string, runId: string) {
  return db.transaction(async (tx) => {
    const key = `agent-summary:${runId}`
    const [existing] = await tx.select({ id: sgBillingUsageLedger.id })
      .from(sgBillingUsageLedger)
      .where(and(eq(sgBillingUsageLedger.tenantId, tenantId), eq(sgBillingUsageLedger.idempotencyKey, key)))
      .limit(1)
    if (existing) return false

    const [subscription] = await tx.select().from(sgWorkspaceSubscriptions)
      .where(eq(sgWorkspaceSubscriptions.tenantId, tenantId))
      .for('update')
      .limit(1)
    if (!subscription || subscription.spendCapCents - subscription.spendUsedCents < MAX_SUMMARY_COST_CENTS) return false

    await tx.update(sgWorkspaceSubscriptions).set({
      spendUsedCents: subscription.spendUsedCents + MAX_SUMMARY_COST_CENTS,
      updatedAt: new Date(),
    }).where(eq(sgWorkspaceSubscriptions.tenantId, tenantId))
    await tx.insert(sgBillingUsageLedger).values({
      tenantId,
      agentRunId: runId,
      idempotencyKey: key,
      entryType: 'charge',
      creditsDelta: 0,
      spendDeltaCents: MAX_SUMMARY_COST_CENTS,
      reference: MODEL,
      details: { maxOutputTokens: MAX_OUTPUT_TOKENS, estimateCents: MAX_SUMMARY_COST_CENTS },
    })
    return true
  })
}

async function refundFailedSummary(tenantId: string, runId: string) {
  await db.transaction(async (tx) => {
    const [refund] = await tx.insert(sgBillingUsageLedger).values({
      tenantId,
      agentRunId: runId,
      idempotencyKey: `agent-summary-refund:${runId}`,
      entryType: 'refund',
      creditsDelta: 0,
      spendDeltaCents: -MAX_SUMMARY_COST_CENTS,
      reference: MODEL,
      details: { reason: 'generation_failed' },
    }).onConflictDoNothing().returning({ id: sgBillingUsageLedger.id })
    if (refund) {
      await tx.update(sgWorkspaceSubscriptions).set({
        spendUsedCents: sql`GREATEST(0, ${sgWorkspaceSubscriptions.spendUsedCents} - ${MAX_SUMMARY_COST_CENTS})`,
        updatedAt: new Date(),
      }).where(eq(sgWorkspaceSubscriptions.tenantId, tenantId))
    }
  })
}

export async function createPrivateRunSummary(input: {
  tenantId: string
  runId: string
  eventType: string
  rankedCandidates: Array<{ score: number; reasons: string[]; requiresApproval: boolean }>
}) {
  const reserved = await reserveSummaryBudget(input.tenantId, input.runId)
  if (!reserved) return null

  try {
    const compactCandidates = input.rankedCandidates.slice(0, 3).map((candidate, index) => ({
      rank: index + 1,
      score: candidate.score,
      requiresManagerApproval: candidate.requiresApproval,
    }))
    const prompt = JSON.stringify({ trigger: input.eventType, candidates: compactCandidates }).slice(0, 3000)
    const result = await generateText({
      model: MODEL,
      instructions: 'Summarize this scheduling recommendation in at most two short sentences. Use only the supplied facts. Do not recommend bypassing policy, do not invent names or facts, and do not choose or commit a candidate. This summary is advisory; deterministic policy checks remain authoritative.',
      prompt,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      temperature: 0.2,
      abortSignal: AbortSignal.timeout(12_000),
    })
    const summary = result.text.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 320)
    if (!summary) throw new Error('empty_ai_summary')
    return summary
  } catch (error) {
    await refundFailedSummary(input.tenantId, input.runId)
    console.error(JSON.stringify({ event: 'agent.summary_failed', runId: input.runId, message: error instanceof Error ? error.message : 'unknown error' }))
    return null
  }
}
