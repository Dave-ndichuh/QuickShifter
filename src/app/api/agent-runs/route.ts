import { NextResponse } from 'next/server'
import { z } from 'zod'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'
import { enqueueAgentRun } from '@/server/create-run'
import { consumeRateLimit } from '@/server/rate-limit'

const runSchema = z.object({
  tenantId: z.string().uuid(),
  triggerEvent: z.enum(['shift.no_show', 'demand.surge', 'coverage.gap', 'personal.focus_block']),
  payload: z.object({
    shiftSlotId: z.string().uuid().optional(),
    note: z.string().trim().max(240).optional(),
    demandIndex: z.number().min(0).max(100).optional(),
  }).strict().default({}),
})

export async function POST(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = runSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Check the event details and try again.' }, { status: 400 })
    const key = request.headers.get('idempotency-key')
    if (!key || key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      return NextResponse.json({ error: 'Provide a valid Idempotency-Key header.' }, { status: 400 })
    }
    await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin', 'manager'])
    if (!await consumeRateLimit({ tenantId: parsed.data.tenantId, bucketKey: `agent-run:${userSession.id}`, windowMs: 60_000, limit: 20 })) {
      return NextResponse.json({ error: 'Too many agent runs. Try again in a minute.' }, { status: 429 })
    }
    const result = await enqueueAgentRun({
      tenantId: parsed.data.tenantId,
      triggerEvent: parsed.data.triggerEvent,
      payload: parsed.data.payload,
      idempotencyKey: key,
      initiatedByUserId: userSession.id,
      actorType: 'user',
    })
    return NextResponse.json({ run: result.run, duplicate: result.duplicate }, { status: result.duplicate ? 200 : 202 })
  } catch (error) {
    return apiError(error)
  }
}
