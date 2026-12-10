import { randomUUID } from 'node:crypto'
import { and, eq, gte, inArray, lt, lte, not, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgSchedulingPolicies, sgShiftAssignments, sgShiftOffers, sgShiftSlots, sgTenantMemberships, sgTenants } from '@/lib/db/schema'
import { assessCandidate } from '@/server/policy'

export class DomainError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'DomainError'
  }
}

export async function commitAssignment(input: {
  tenantId: string
  shiftSlotId: string
  membershipId: string
  actorUserId: string
  source: 'manual' | 'agent' | 'claim' | 'swap'
  actorType?: 'user' | 'agent'
  approveThreshold?: boolean
  agentRunId?: string
  offerId?: string
  decisionReason?: string
}) {
  try {
    return await db.transaction(async (tx) => {
    const [slot] = await tx.select().from(sgShiftSlots)
      .where(and(eq(sgShiftSlots.id, input.shiftSlotId), eq(sgShiftSlots.tenantId, input.tenantId)))
      .for('update')
      .limit(1)
    if (!slot) throw new DomainError('NOT_FOUND', 'That shift is no longer available.')
    if (!['open', 'partially_filled'].includes(slot.status) || slot.filledCount >= slot.capacity) {
      throw new DomainError('CONFLICT', 'This shift has already been filled.')
    }

    const [membership] = await tx.select().from(sgTenantMemberships)
      .where(and(
        eq(sgTenantMemberships.id, input.membershipId),
        eq(sgTenantMemberships.tenantId, input.tenantId),
        eq(sgTenantMemberships.active, true),
      ))
      .for('update')
      .limit(1)
    if (!membership) throw new DomainError('NOT_FOUND', 'An active team membership is required.')

    const [policy] = await tx.select().from(sgSchedulingPolicies)
      .where(eq(sgSchedulingPolicies.tenantId, input.tenantId))
      .limit(1)
    const [tenant] = await tx.select({ timezone: sgTenants.timezone, workspaceType: sgTenants.workspaceType })
      .from(sgTenants)
      .where(eq(sgTenants.id, input.tenantId))
      .limit(1)
    if (!policy || !tenant) throw new DomainError('NOT_FOUND', 'Workspace policy is unavailable.')

    const windowStart = new Date(slot.startsAt.getTime() - 14 * 86_400_000)
    const windowEnd = new Date(slot.endsAt.getTime() + 14 * 86_400_000)
    const previousAssignments = await tx.select({ startsAt: sgShiftSlots.startsAt, endsAt: sgShiftSlots.endsAt })
      .from(sgShiftAssignments)
      .innerJoin(sgShiftSlots, and(
        eq(sgShiftAssignments.shiftSlotId, sgShiftSlots.id),
        eq(sgShiftAssignments.tenantId, sgShiftSlots.tenantId),
      ))
      .where(and(
        eq(sgShiftAssignments.tenantId, input.tenantId),
        eq(sgShiftAssignments.membershipId, membership.id),
        eq(sgShiftAssignments.status, 'confirmed'),
        gte(sgShiftSlots.startsAt, windowStart),
        lte(sgShiftSlots.startsAt, windowEnd),
      ))

    const assessment = assessCandidate({
      candidate: {
        id: membership.id,
        active: membership.active,
        skills: membership.skills,
        certifications: membership.certifications,
        maxWeeklyHours: Number(membership.maxWeeklyHours),
        maxConsecutiveDays: membership.maxConsecutiveDays,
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
      existingAssignments: previousAssignments,
    })

    if (!assessment.eligible) throw new DomainError('POLICY_BLOCKED', assessment.reasons.join('. '))
    if (assessment.requiresApproval && !input.approveThreshold) {
      throw new DomainError('POLICY_BLOCKED', 'This assignment crosses the overtime threshold and needs manager approval.')
    }

    const nextFilledCount = slot.filledCount + 1
    const [updatedSlot] = await tx.update(sgShiftSlots).set({
      filledCount: nextFilledCount,
      status: nextFilledCount >= slot.capacity ? 'filled' : 'partially_filled',
      version: slot.version + 1,
      updatedAt: new Date(),
    }).where(and(
      eq(sgShiftSlots.id, slot.id),
      eq(sgShiftSlots.tenantId, input.tenantId),
      eq(sgShiftSlots.version, slot.version),
      lt(sgShiftSlots.filledCount, sgShiftSlots.capacity),
      inArray(sgShiftSlots.status, ['open', 'partially_filled']),
    )).returning({ id: sgShiftSlots.id })
    if (!updatedSlot) throw new DomainError('CONFLICT', 'Another update changed this shift. Refresh and try again.')

    const [assignment] = await tx.insert(sgShiftAssignments).values({
      tenantId: input.tenantId,
      shiftSlotId: slot.id,
      membershipId: membership.id,
      source: input.source,
      status: 'confirmed',
      createdByUserId: input.actorUserId,
    }).returning()
    if (!assignment) throw new DomainError('CONFLICT', 'Unable to save this assignment.')

    if (input.agentRunId && input.offerId) {
      const [acceptedOffer] = await tx.update(sgShiftOffers).set({ status: 'accepted', respondedAt: new Date() })
        .where(and(
          eq(sgShiftOffers.id, input.offerId),
          eq(sgShiftOffers.tenantId, input.tenantId),
          eq(sgShiftOffers.agentRunId, input.agentRunId),
          inArray(sgShiftOffers.status, ['offered', 'accepted']),
        )).returning({ id: sgShiftOffers.id })
      if (!acceptedOffer) throw new DomainError('CONFLICT', 'This offer is no longer available.')

      await tx.update(sgShiftOffers).set({ status: 'cancelled', respondedAt: new Date() }).where(and(
        eq(sgShiftOffers.tenantId, input.tenantId),
        eq(sgShiftOffers.agentRunId, input.agentRunId),
        eq(sgShiftOffers.status, 'offered'),
        not(eq(sgShiftOffers.id, input.offerId)),
      ))
      const [committedRun] = await tx.update(sgAgentRuns).set({
        state: 'committed',
        approvalRequired: false,
        updatedAt: new Date(),
        decisionLog: sql`${sgAgentRuns.decisionLog} || ${JSON.stringify([{ stage: 'assignment_committed', at: new Date().toISOString(), assignmentId: assignment.id }])}::jsonb`,
      }).where(and(
        eq(sgAgentRuns.id, input.agentRunId),
        eq(sgAgentRuns.tenantId, input.tenantId),
        inArray(sgAgentRuns.state, ['awaiting_confirmation', 'pending_approval']),
      )).returning({ id: sgAgentRuns.id })
      if (!committedRun) throw new DomainError('CONFLICT', 'This agent run is no longer awaiting a decision.')
    }

    await tx.insert(sgAuditLogs).values({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      actorType: input.actorType ?? (input.source === 'agent' ? 'agent' : 'user'),
      action: 'shift.assignment_committed',
      resourceType: 'shift_slot',
      resourceId: slot.id,
      runId: input.agentRunId,
      traceId: randomUUID(),
      eventData: {
        assignmentId: assignment.id,
        source: input.source,
        version: slot.version + 1,
        ...(input.decisionReason ? { decisionReason: input.decisionReason } : {}),
      },
    })

    return { assignment, assessment }
    })
  } catch (error) {
    if (error instanceof DomainError && error.code === 'CONFLICT') {
      try {
        await db.insert(sgAuditLogs).values({
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorType: input.actorType ?? (input.source === 'agent' ? 'agent' : 'user'),
          action: 'shift.assignment_conflict_prevented',
          resourceType: 'shift_slot',
          resourceId: input.shiftSlotId,
          traceId: randomUUID(),
          eventData: { source: input.source, code: error.code },
        })
      } catch {
        console.error(JSON.stringify({ event: 'scheduling.conflict_audit_failed', tenant_id: input.tenantId, shift_slot_id: input.shiftSlotId }))
      }
    }
    throw error
  }
}
