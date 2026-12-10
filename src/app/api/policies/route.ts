import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgSchedulingPolicies } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'

const updatePolicySchema = z.object({
  tenantId: z.string().uuid(),
  automationMode: z.enum(['suggest_only', 'guardrailed_auto', 'approval_required']).optional(),
  maxConsecutiveDays: z.number().int().min(1).max(14).optional(),
  maxWeeklyHours: z.number().min(1).max(80).optional(),
  minimumRestHours: z.number().min(0).max(24).optional(),
  overtimeApprovalHours: z.number().min(1).max(80).optional(),
  spendApprovalCents: z.number().int().min(0).max(5_000_000).optional(),
  soloWeeklyCapacityHours: z.number().min(1).max(80).optional(),
  defaultBufferMinutes: z.number().int().min(0).max(180).optional(),
  requiredCertifications: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
}).strict()

export async function GET(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const tenantId = new URL(request.url).searchParams.get('tenantId')
    if (!tenantId) return NextResponse.json({ error: 'Workspace is required.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, tenantId, ['owner', 'admin', 'manager', 'member'])
    const [policy] = await db.select().from(sgSchedulingPolicies).where(eq(sgSchedulingPolicies.tenantId, tenantId)).limit(1)
    if (!policy) return NextResponse.json({ error: 'Policy not found.' }, { status: 404 })
    return NextResponse.json({ policy })
  } catch (error) {
    return apiError(error)
  }
}

export async function PATCH(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = updatePolicySchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'One or more policy values are invalid.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin'])
    const { tenantId, maxWeeklyHours, minimumRestHours, overtimeApprovalHours, soloWeeklyCapacityHours, ...allowedChanges } = parsed.data
    const [policy] = await db.update(sgSchedulingPolicies).set({
      ...allowedChanges,
      ...(maxWeeklyHours !== undefined ? { maxWeeklyHours: String(maxWeeklyHours) } : {}),
      ...(minimumRestHours !== undefined ? { minimumRestHours: String(minimumRestHours) } : {}),
      ...(overtimeApprovalHours !== undefined ? { overtimeApprovalHours: String(overtimeApprovalHours) } : {}),
      ...(soloWeeklyCapacityHours !== undefined ? { soloWeeklyCapacityHours: String(soloWeeklyCapacityHours) } : {}),
      updatedAt: new Date(),
    })
      .where(eq(sgSchedulingPolicies.tenantId, tenantId))
      .returning()
    if (!policy) return NextResponse.json({ error: 'Policy not found.' }, { status: 404 })

    await db.insert(sgAuditLogs).values({
      tenantId,
      actorUserId: userSession.id,
      actorType: 'user',
      action: 'policy.updated',
      resourceType: 'scheduling_policy',
      resourceId: policy.id,
      traceId: randomUUID(),
      eventData: { changedFields: Object.keys(allowedChanges) },
    })
    return NextResponse.json({ policy })
  } catch (error) {
    return apiError(error)
  }
}
