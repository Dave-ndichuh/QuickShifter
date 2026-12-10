import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgIdempotencyKeys } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { getWorkspaceForUser, requireSessionUser } from '@/server/identity'
import { commitAssignment } from '@/server/scheduling'
import { consumeRateLimit } from '@/server/rate-limit'

const claimSchema = z.object({ tenantId: z.string().uuid(), shiftSlotId: z.string().uuid() })

export async function POST(request: Request) {
  let idempotencyRecord: string | null = null
  try {
    const userSession = await requireSessionUser()
    const parsed = claimSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'A valid workspace and shift are required.' }, { status: 400 })
    const key = request.headers.get('idempotency-key')
    if (!key || key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      return NextResponse.json({ error: 'Provide a valid Idempotency-Key header.' }, { status: 400 })
    }

    const workspace = await getWorkspaceForUser(userSession.id, parsed.data.tenantId)
    if (!workspace) return NextResponse.json({ error: 'You do not have access to this workspace.' }, { status: 403 })
    if (!await consumeRateLimit({ tenantId: workspace.tenantId, bucketKey: `claim:${userSession.id}`, windowMs: 60_000, limit: 30 })) {
      return NextResponse.json({ error: 'Too many claim attempts. Try again in a minute.' }, { status: 429 })
    }
    const requestHash = createHash('sha256').update(`${workspace.tenantId}:${parsed.data.shiftSlotId}:${workspace.membershipId}`).digest('hex')
    const [createdKey] = await db.insert(sgIdempotencyKeys).values({
      tenantId: workspace.tenantId,
      operation: 'shift.claim',
      idempotencyKey: key,
      requestHash,
      state: 'in_progress',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }).onConflictDoNothing().returning({ id: sgIdempotencyKeys.id })

    if (!createdKey) {
      const [existingKey] = await db.select().from(sgIdempotencyKeys).where(and(
        eq(sgIdempotencyKeys.tenantId, workspace.tenantId),
        eq(sgIdempotencyKeys.operation, 'shift.claim'),
        eq(sgIdempotencyKeys.idempotencyKey, key),
      )).limit(1)
      if (!existingKey || existingKey.requestHash !== requestHash) return NextResponse.json({ error: 'This idempotency key was already used for a different request.' }, { status: 409 })
      if (existingKey.state === 'completed' && existingKey.responseBody) return NextResponse.json(existingKey.responseBody, { status: existingKey.responseStatus ?? 200 })
      if (existingKey.state === 'in_progress') return NextResponse.json({ status: 'in_progress' }, { status: 202 })
      const [retriedKey] = await db.update(sgIdempotencyKeys).set({ state: 'in_progress', responseBody: null, responseStatus: null })
        .where(eq(sgIdempotencyKeys.id, existingKey.id)).returning({ id: sgIdempotencyKeys.id })
      if (!retriedKey) return NextResponse.json({ error: 'Unable to retry this request.' }, { status: 409 })
      idempotencyRecord = existingKey.id
    } else {
      idempotencyRecord = createdKey.id
    }

    const result = await commitAssignment({
      tenantId: workspace.tenantId,
      shiftSlotId: parsed.data.shiftSlotId,
      membershipId: workspace.membershipId,
      actorUserId: userSession.id,
      source: 'claim',
    })
    const responseBody = { assignmentId: result.assignment.id, status: result.assignment.status }
    await db.update(sgIdempotencyKeys).set({ state: 'completed', responseStatus: 201, responseBody })
      .where(eq(sgIdempotencyKeys.id, idempotencyRecord))
    return NextResponse.json(responseBody, { status: 201 })
  } catch (error) {
    if (idempotencyRecord) {
      await db.update(sgIdempotencyKeys).set({ state: 'failed' }).where(eq(sgIdempotencyKeys.id, idempotencyRecord)).catch(() => undefined)
    }
    return apiError(error)
  }
}
