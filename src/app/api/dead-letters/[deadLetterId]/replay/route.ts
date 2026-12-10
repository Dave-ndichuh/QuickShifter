import { NextResponse } from 'next/server'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgDeadLetters } from '@/lib/db/schema'
import { enqueueAgentRun } from '@/server/create-run'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'
import { DomainError } from '@/server/scheduling'
import { randomUUID } from 'node:crypto'

const replaySchema = z.object({ tenantId: z.string().uuid() })

export async function POST(request: Request, { params }: { params: Promise<{ deadLetterId: string }> }) {
  try {
    const user = await requireSessionUser()
    const { deadLetterId } = await params
    const parsed = replaySchema.safeParse(await request.json())
    if (!parsed.success || !z.string().uuid().safeParse(deadLetterId).success) {
      return NextResponse.json({ error: 'Select a valid dead-letter record and workspace.' }, { status: 400 })
    }
    await requireWorkspaceRole(user.id, parsed.data.tenantId, ['owner', 'admin', 'manager'])

    const [deadLetter] = await db.select().from(sgDeadLetters).where(and(
      eq(sgDeadLetters.id, deadLetterId),
      eq(sgDeadLetters.tenantId, parsed.data.tenantId),
    )).limit(1)
    if (!deadLetter) return NextResponse.json({ error: 'Dead-letter record not found.' }, { status: 404 })
    if (deadLetter.replayedAt) return NextResponse.json({ error: 'This job has already been replayed.' }, { status: 409 })

    const runId = typeof deadLetter.payload.runId === 'string' ? deadLetter.payload.runId : null
    if (!runId) throw new DomainError('CONFLICT', 'This dead-letter record cannot be replayed as an agent run.')
    const [failedRun] = await db.select().from(sgAgentRuns).where(and(
      eq(sgAgentRuns.id, runId),
      eq(sgAgentRuns.tenantId, parsed.data.tenantId),
      eq(sgAgentRuns.state, 'failed'),
    )).limit(1)
    if (!failedRun) throw new DomainError('CONFLICT', 'The original agent run is no longer in a replayable state.')

    const replay = await enqueueAgentRun({
      tenantId: parsed.data.tenantId,
      triggerEvent: failedRun.triggerEvent,
      payload: failedRun.triggerPayload,
      idempotencyKey: `dead-letter-replay:${deadLetter.id}`,
      initiatedByUserId: user.id,
      actorType: 'user',
    })
    const [marked] = await db.update(sgDeadLetters).set({ replayedAt: new Date() }).where(and(
      eq(sgDeadLetters.id, deadLetter.id),
      eq(sgDeadLetters.tenantId, parsed.data.tenantId),
      isNull(sgDeadLetters.replayedAt),
    )).returning({ id: sgDeadLetters.id })
    if (marked) {
      await db.insert(sgAuditLogs).values({
        tenantId: parsed.data.tenantId,
        actorUserId: user.id,
        actorType: 'user',
        action: 'queue.dead_letter_replay_requested',
        resourceType: 'dead_letter',
        resourceId: deadLetter.id,
        runId: replay.run.id,
        traceId: randomUUID(),
        eventData: { replayRunId: replay.run.id },
      })
    }

    return NextResponse.json({ runId: replay.run.id, duplicate: replay.duplicate }, { status: marked ? 202 : 200 })
  } catch (error) {
    return apiError(error)
  }
}
