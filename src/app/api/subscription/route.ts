import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { and, eq, lte } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgWorkspaceSubscriptions } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'

const spendCapSchema = z.object({ tenantId: z.string().uuid(), spendCapCents: z.number().int().min(0).max(50_000) })

export async function PATCH(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = spendCapSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Set a spend cap between $0 and $500.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin'])

    const [subscription] = await db.update(sgWorkspaceSubscriptions).set({
      spendCapCents: parsed.data.spendCapCents,
      updatedAt: new Date(),
    }).where(and(
      eq(sgWorkspaceSubscriptions.tenantId, parsed.data.tenantId),
      lte(sgWorkspaceSubscriptions.spendUsedCents, parsed.data.spendCapCents),
    )).returning({ spendCapCents: sgWorkspaceSubscriptions.spendCapCents, spendUsedCents: sgWorkspaceSubscriptions.spendUsedCents })
    if (!subscription) return NextResponse.json({ error: 'The cap cannot be lower than the amount already reserved this period.' }, { status: 409 })

    await db.insert(sgAuditLogs).values({
      tenantId: parsed.data.tenantId,
      actorUserId: userSession.id,
      actorType: 'user',
      action: 'billing.spend_cap_updated',
      resourceType: 'workspace_subscription',
      traceId: randomUUID(),
      eventData: { spendCapCents: subscription.spendCapCents },
    })
    return NextResponse.json({ subscription })
  } catch (error) {
    return apiError(error)
  }
}
