import { NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAgentRuns, sgShiftOffers } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'
import { commitAssignment, DomainError } from '@/server/scheduling'

const approvalSchema = z.object({ tenantId: z.string().uuid(), offerId: z.string().uuid() })

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const userSession = await requireSessionUser()
    const { runId } = await context.params
    const parsed = approvalSchema.safeParse(await request.json())
    if (!parsed.success || !/^[0-9a-f-]{36}$/i.test(runId)) return NextResponse.json({ error: 'A valid run and offer are required.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin', 'manager'])

    const [run] = await db.select().from(sgAgentRuns).where(and(
      eq(sgAgentRuns.id, runId),
      eq(sgAgentRuns.tenantId, parsed.data.tenantId),
      inArray(sgAgentRuns.state, ['pending_approval', 'awaiting_confirmation']),
    )).limit(1)
    if (!run) throw new DomainError('CONFLICT', 'This run is no longer awaiting approval.')
    const [offer] = await db.select().from(sgShiftOffers).where(and(
      eq(sgShiftOffers.id, parsed.data.offerId),
      eq(sgShiftOffers.agentRunId, run.id),
      eq(sgShiftOffers.tenantId, parsed.data.tenantId),
      inArray(sgShiftOffers.status, ['offered', 'accepted']),
    )).limit(1)
    if (!offer || offer.expiresAt <= new Date()) throw new DomainError('CONFLICT', 'This offer has expired or was already resolved.')

    const result = await commitAssignment({
      tenantId: parsed.data.tenantId,
      shiftSlotId: offer.shiftSlotId,
      membershipId: offer.membershipId,
      actorUserId: userSession.id,
      actorType: 'user',
      source: 'agent',
      approveThreshold: true,
      agentRunId: run.id,
      offerId: offer.id,
      decisionReason: 'Approved by a workspace manager.',
    })
    return NextResponse.json({ assignmentId: result.assignment.id, status: 'committed' })
  } catch (error) {
    return apiError(error)
  }
}
