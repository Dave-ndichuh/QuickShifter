import { NextResponse } from 'next/server'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgSchedulingPolicies, sgShiftOffers } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { getWorkspaceForUser, requireSessionUser } from '@/server/identity'
import { commitAssignment, DomainError } from '@/server/scheduling'

const responseSchema = z.object({ tenantId: z.string().uuid(), offerId: z.string().uuid(), response: z.enum(['accept', 'decline']) })

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const userSession = await requireSessionUser()
    const { runId } = await context.params
    const parsed = responseSchema.safeParse(await request.json())
    if (!parsed.success || !/^[0-9a-f-]{36}$/i.test(runId)) return NextResponse.json({ error: 'A valid run and offer are required.' }, { status: 400 })
    const workspace = await getWorkspaceForUser(userSession.id, parsed.data.tenantId)
    if (!workspace) return NextResponse.json({ error: 'You do not have access to this workspace.' }, { status: 403 })

    const [run] = await db.select().from(sgAgentRuns).where(and(
      eq(sgAgentRuns.id, runId),
      eq(sgAgentRuns.tenantId, workspace.tenantId),
      inArray(sgAgentRuns.state, ['pending_approval', 'awaiting_confirmation']),
    )).limit(1)
    const [offer] = await db.select().from(sgShiftOffers).where(and(
      eq(sgShiftOffers.id, parsed.data.offerId),
      eq(sgShiftOffers.agentRunId, runId),
      eq(sgShiftOffers.tenantId, workspace.tenantId),
      eq(sgShiftOffers.membershipId, workspace.membershipId),
    )).limit(1)
    if (!run || !offer || offer.status !== 'offered' || offer.expiresAt <= new Date()) {
      throw new DomainError('CONFLICT', 'This offer is no longer available.')
    }

    if (parsed.data.response === 'decline') {
      const [declined] = await db.update(sgShiftOffers).set({ status: 'declined', respondedAt: new Date() }).where(and(
        eq(sgShiftOffers.id, offer.id),
        eq(sgShiftOffers.tenantId, workspace.tenantId),
        eq(sgShiftOffers.status, 'offered'),
        lt(sgShiftOffers.expiresAt, new Date(Date.now() + 1)),
      )).returning({ id: sgShiftOffers.id })
      if (!declined) throw new DomainError('CONFLICT', 'This offer was already updated.')
      const [remaining] = await db.select({ count: sql<number>`count(*)::int` }).from(sgShiftOffers).where(and(
        eq(sgShiftOffers.tenantId, workspace.tenantId),
        eq(sgShiftOffers.agentRunId, runId),
        eq(sgShiftOffers.status, 'offered'),
      ))
      if (Number(remaining?.count ?? 0) === 0) {
        await db.update(sgAgentRuns).set({
          state: 'escalated',
          updatedAt: new Date(),
          decisionLog: sql`${sgAgentRuns.decisionLog} || ${JSON.stringify([{ stage: 'offers_declined', at: new Date().toISOString() }])}::jsonb`,
        }).where(and(eq(sgAgentRuns.id, runId), eq(sgAgentRuns.tenantId, workspace.tenantId)))
      }
      await db.insert(sgAuditLogs).values({
        tenantId: workspace.tenantId,
        actorUserId: userSession.id,
        actorType: 'user',
        action: 'agent.offer_declined',
        resourceType: 'shift_offer',
        resourceId: offer.id,
        runId,
        traceId: run.traceId,
        eventData: {},
      })
      return NextResponse.json({ status: 'declined' })
    }

    const [policy] = await db.select().from(sgSchedulingPolicies).where(eq(sgSchedulingPolicies.tenantId, workspace.tenantId)).limit(1)
    const rationale = offer.rationale
    const requiresApproval = run.approvalRequired || policy?.automationMode !== 'guardrailed_auto' || rationale.requiresApproval === true
    if (requiresApproval) {
      await db.transaction(async (tx) => {
        await tx.update(sgShiftOffers).set({ status: 'accepted', respondedAt: new Date() }).where(and(
          eq(sgShiftOffers.id, offer.id), eq(sgShiftOffers.tenantId, workspace.tenantId), eq(sgShiftOffers.status, 'offered'),
        ))
        await tx.update(sgShiftOffers).set({ status: 'cancelled', respondedAt: new Date() }).where(and(
          eq(sgShiftOffers.tenantId, workspace.tenantId),
          eq(sgShiftOffers.agentRunId, runId),
          eq(sgShiftOffers.status, 'offered'),
          sql`${sgShiftOffers.id} <> ${offer.id}`,
        ))
        await tx.update(sgAgentRuns).set({
          state: 'pending_approval',
          approvalRequired: true,
          updatedAt: new Date(),
          decisionLog: sql`${sgAgentRuns.decisionLog} || ${JSON.stringify([{ stage: 'offer_accepted_waiting_approval', at: new Date().toISOString() }])}::jsonb`,
        }).where(and(eq(sgAgentRuns.id, runId), eq(sgAgentRuns.tenantId, workspace.tenantId)))
        await tx.insert(sgAuditLogs).values({
          tenantId: workspace.tenantId,
          actorUserId: userSession.id,
          actorType: 'user',
          action: 'agent.offer_accepted',
          resourceType: 'shift_offer',
          resourceId: offer.id,
          runId,
          traceId: run.traceId,
          eventData: { waitingForManager: true },
        })
      })
      return NextResponse.json({ status: 'pending_approval' })
    }

    const result = await commitAssignment({
      tenantId: workspace.tenantId,
      shiftSlotId: offer.shiftSlotId,
      membershipId: workspace.membershipId,
      actorUserId: userSession.id,
      actorType: 'user',
      source: 'agent',
      approveThreshold: false,
      agentRunId: run.id,
      offerId: offer.id,
    })
    return NextResponse.json({ status: 'committed', assignmentId: result.assignment.id })
  } catch (error) {
    return apiError(error)
  }
}
