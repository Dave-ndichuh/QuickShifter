import { randomBytes, randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgBillingUsageLedger, sgSchedulingPolicies, sgSites, sgTenantMemberships, sgTenants, sgWorkspaceSubscriptions } from '@/lib/db/schema'
import { requireSessionUser } from '@/server/identity'

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  workspaceType: z.enum(['organization_multi_site', 'business_team', 'solo_operator']),
  timezone: z.string().trim().min(1).max(80),
})

function getErrorResponse(error: unknown) {
  if (error instanceof Error && error.message === 'UNAUTHORIZED') {
    return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 })
  }
  console.error(JSON.stringify({ event: 'workspace.create_failed', message: error instanceof Error ? error.message : 'unknown error' }))
  return NextResponse.json({ error: 'Unable to create your workspace right now.' }, { status: 500 })
}

export async function POST(request: Request) {
  try {
    const user = await requireSessionUser()
    const body = createWorkspaceSchema.safeParse(await request.json())
    if (!body.success) return NextResponse.json({ error: 'Check the workspace details and try again.' }, { status: 400 })

    try {
      new Intl.DateTimeFormat('en-US', { timeZone: body.data.timezone })
    } catch {
      return NextResponse.json({ error: 'Enter a valid IANA time zone.' }, { status: 400 })
    }

    const suffix = randomBytes(3).toString('hex')
    const slug = `${body.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'workspace'}-${suffix}`
    const traceId = randomUUID()
    const now = new Date()
    const periodStartsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const periodEndsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))

    const workspace = await db.transaction(async (tx) => {
      const [tenant] = await tx.insert(sgTenants).values({
        name: body.data.name,
        slug,
        workspaceType: body.data.workspaceType,
        timezone: body.data.timezone,
        createdByUserId: user.id,
      }).returning()
      if (!tenant) throw new Error('TENANT_CREATE_FAILED')

      if (body.data.workspaceType !== 'solo_operator') {
        await tx.insert(sgSites).values({ tenantId: tenant.id, name: 'Main site', slug: 'main', timezone: body.data.timezone })
      }
      await tx.insert(sgTenantMemberships).values({ tenantId: tenant.id, userId: user.id, role: 'owner' })
      await tx.insert(sgSchedulingPolicies).values({ tenantId: tenant.id })
      await tx.insert(sgWorkspaceSubscriptions).values({
        tenantId: tenant.id,
        plan: 'baseline',
        monthlyRunCredits: 10,
        creditsRemaining: 10,
        spendCapCents: 0,
        spendUsedCents: 0,
        periodStartsAt,
        periodEndsAt,
      })
      await tx.insert(sgBillingUsageLedger).values({
        tenantId: tenant.id,
        idempotencyKey: `workspace-grant:${tenant.id}`,
        entryType: 'grant',
        creditsDelta: 10,
        spendDeltaCents: 0,
        reference: 'baseline monthly credits',
        details: { plan: 'baseline' },
      })
      await tx.insert(sgAuditLogs).values({
        tenantId: tenant.id,
        actorUserId: user.id,
        actorType: 'user',
        action: 'workspace.created',
        resourceType: 'tenant',
        resourceId: tenant.id,
        traceId,
        eventData: { workspaceType: body.data.workspaceType },
      })
      return tenant
    })

    return NextResponse.json({ workspace: { id: workspace.id, name: workspace.name, timezone: workspace.timezone } }, { status: 201 })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return getErrorResponse(error)
    return getErrorResponse(error)
  }
}
