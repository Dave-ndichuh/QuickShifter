import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgSchedulingPolicies, sgShiftAssignments, sgShiftOffers, sgShiftSlots, sgTenantMemberships, sgTenants } from '@/lib/db/schema'
import { createPrivateRunSummary } from '@/server/ai-summary'
import { assessCandidate } from '@/server/policy'

const OFFER_TTL_MS = 15 * 60 * 1000
const MAX_CANDIDATES = 3

export async function evaluateAgentRun(runId: string, tenantId: string) {
  const [run] = await db.select().from(sgAgentRuns).where(and(
    eq(sgAgentRuns.id, runId),
    eq(sgAgentRuns.tenantId, tenantId),
  )).limit(1)
  if (!run || ['committed', 'escalated', 'failed', 'cancelled'].includes(run.state)) return

  await db.update(sgAgentRuns).set({
    state: 'evaluating_policy',
    attemptCount: run.attemptCount + 1,
    updatedAt: new Date(),
  }).where(and(eq(sgAgentRuns.id, runId), eq(sgAgentRuns.tenantId, tenantId)))

  const payload = run.triggerPayload
  const requestedSlotId = typeof payload.shiftSlotId === 'string' ? payload.shiftSlotId : null
  const [slot] = requestedSlotId
    ? await db.select().from(sgShiftSlots).where(and(
        eq(sgShiftSlots.id, requestedSlotId),
        eq(sgShiftSlots.tenantId, tenantId),
      )).limit(1)
    : await db.select().from(sgShiftSlots).where(and(
        eq(sgShiftSlots.tenantId, tenantId),
        inArray(sgShiftSlots.status, ['open', 'partially_filled']),
        gte(sgShiftSlots.startsAt, new Date()),
      )).orderBy(asc(sgShiftSlots.startsAt)).limit(1)

  if (!slot || !['open', 'partially_filled'].includes(slot.status) || slot.filledCount >= slot.capacity) {
    await finishRun({ run, tenantId, state: 'escalated', approvalRequired: true, details: { reason: 'No available shift coverage was found.' } })
    return
  }

  const [policy] = await db.select().from(sgSchedulingPolicies).where(eq(sgSchedulingPolicies.tenantId, tenantId)).limit(1)
  const [tenant] = await db.select().from(sgTenants).where(eq(sgTenants.id, tenantId)).limit(1)
  if (!policy || !tenant) throw new Error('Agent workspace policy is unavailable.')

  const members = await db.select().from(sgTenantMemberships).where(and(
    eq(sgTenantMemberships.tenantId, tenantId),
    eq(sgTenantMemberships.active, true),
  ))
  const rangeStart = new Date(slot.startsAt.getTime() - 14 * 86_400_000)
  const rangeEnd = new Date(slot.endsAt.getTime() + 14 * 86_400_000)
  const assignments = await db.select({
    membershipId: sgShiftAssignments.membershipId,
    startsAt: sgShiftSlots.startsAt,
    endsAt: sgShiftSlots.endsAt,
  }).from(sgShiftAssignments)
    .innerJoin(sgShiftSlots, and(
      eq(sgShiftAssignments.shiftSlotId, sgShiftSlots.id),
      eq(sgShiftAssignments.tenantId, sgShiftSlots.tenantId),
    ))
    .where(and(
      eq(sgShiftAssignments.tenantId, tenantId),
      eq(sgShiftAssignments.status, 'confirmed'),
      gte(sgShiftSlots.startsAt, rangeStart),
      lte(sgShiftSlots.startsAt, rangeEnd),
    ))

  const byMember = new Map<string, typeof assignments>()
  for (const assignment of assignments) {
    const group = byMember.get(assignment.membershipId) ?? []
    group.push(assignment)
    byMember.set(assignment.membershipId, group)
  }

  const ranked = members.map((member) => {
    const assessment = assessCandidate({
      candidate: {
        id: member.id,
        active: member.active,
        skills: member.skills,
        certifications: member.certifications,
        maxWeeklyHours: Number(member.maxWeeklyHours),
        maxConsecutiveDays: member.maxConsecutiveDays,
      },
      policy: {
        maxWeeklyHours: Number(policy.maxWeeklyHours),
        maxConsecutiveDays: policy.maxConsecutiveDays,
        minimumRestHours: Number(policy.minimumRestHours),
        overtimeApprovalHours: Number(policy.overtimeApprovalHours),
        defaultBufferMinutes: policy.defaultBufferMinutes,
        soloWeeklyCapacityHours: Number(policy.soloWeeklyCapacityHours),
      },
      slot: {
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        workspaceTimezone: tenant.timezone,
        workspaceType: tenant.workspaceType,
        requiredSkills: slot.requiredSkills,
        requiredCertifications: policy.requiredCertifications,
      },
      existingAssignments: byMember.get(member.id) ?? [],
    })
    return { member, assessment }
  }).filter((item) => item.assessment.eligible)
    .sort((a, b) => b.assessment.score - a.assessment.score || a.member.id.localeCompare(b.member.id))
    .slice(0, MAX_CANDIDATES)

  if (!ranked.length) {
    await finishRun({
      run,
      tenantId,
      state: 'escalated',
      approvalRequired: true,
      details: { reason: 'No candidate passed the hard policy checks.', candidateCount: members.length },
    })
    return
  }

  const requiresApproval = policy.automationMode !== 'guardrailed_auto' || ranked[0].assessment.requiresApproval
  const nextState = requiresApproval ? 'pending_approval' : 'awaiting_confirmation'
  const offerExpiresAt = new Date(Date.now() + OFFER_TTL_MS)
  await db.update(sgAgentRuns).set({ state: 'dispatching_offers', updatedAt: new Date() })
    .where(and(eq(sgAgentRuns.id, run.id), eq(sgAgentRuns.tenantId, tenantId)))

  await db.insert(sgShiftOffers).values(ranked.map(({ member, assessment }, index) => ({
    tenantId,
    agentRunId: run.id,
    shiftSlotId: slot.id,
    membershipId: member.id,
    rank: index + 1,
    score: assessment.score.toFixed(3),
    rationale: { reasons: assessment.reasons, requiresApproval: assessment.requiresApproval },
    status: 'offered',
    expiresAt: offerExpiresAt,
  }))).onConflictDoNothing()

  const aiSummary = await createPrivateRunSummary({
    tenantId,
    runId: run.id,
    eventType: run.triggerEvent,
    rankedCandidates: ranked.map(({ assessment }) => ({
      score: assessment.score,
      reasons: assessment.reasons,
      requiresApproval: assessment.requiresApproval,
    })),
  })
  const decisionLog = [
    ...run.decisionLog,
    {
      stage: 'policy_evaluation',
      at: new Date().toISOString(),
      result: 'ranked',
      eligibleCandidates: ranked.length,
      requiredApproval: requiresApproval,
      summary: aiSummary ?? null,
      summaryMode: aiSummary ? 'ai_advisory' : 'deterministic',
    },
  ]
  await db.update(sgAgentRuns).set({
    state: nextState,
    approvalRequired: requiresApproval,
    expiresAt: offerExpiresAt,
    decisionLog,
    updatedAt: new Date(),
  }).where(and(eq(sgAgentRuns.id, run.id), eq(sgAgentRuns.tenantId, tenantId)))
  await db.insert(sgAuditLogs).values({
    tenantId,
    actorType: 'agent',
    action: 'agent.candidates_ranked',
    resourceType: 'agent_run',
    resourceId: run.id,
    runId: run.id,
    traceId: run.traceId,
    eventData: { state: nextState, candidateCount: ranked.length, shiftSlotId: slot.id },
  })
}

async function finishRun(input: {
  run: typeof sgAgentRuns.$inferSelect
  tenantId: string
  state: 'escalated'
  approvalRequired: boolean
  details: Record<string, unknown>
}) {
  const decisionLog = [...input.run.decisionLog, {
    stage: 'policy_evaluation',
    at: new Date().toISOString(),
    result: input.state,
    ...input.details,
  }]
  await db.update(sgAgentRuns).set({ state: input.state, approvalRequired: input.approvalRequired, decisionLog, updatedAt: new Date() })
    .where(and(eq(sgAgentRuns.id, input.run.id), eq(sgAgentRuns.tenantId, input.tenantId)))
  await db.insert(sgAuditLogs).values({
    tenantId: input.tenantId,
    actorType: 'agent',
    action: `agent.${input.state}`,
    resourceType: 'agent_run',
    resourceId: input.run.id,
    runId: input.run.id,
    traceId: input.run.traceId,
    eventData: input.details,
  })
}
