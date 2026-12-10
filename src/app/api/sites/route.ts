import { randomBytes, randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgSites } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'

const siteSchema = z.object({
  tenantId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  timezone: z.string().trim().min(1).max(80),
})

export async function GET(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const tenantId = new URL(request.url).searchParams.get('tenantId')
    if (!tenantId) return NextResponse.json({ error: 'Workspace is required.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, tenantId, ['owner', 'admin', 'manager', 'member'])
    const sites = await db.select({ id: sgSites.id, name: sgSites.name, timezone: sgSites.timezone })
      .from(sgSites)
      .where(and(eq(sgSites.tenantId, tenantId), eq(sgSites.active, true)))
      .orderBy(asc(sgSites.name))
    return NextResponse.json({ sites })
  } catch (error) {
    return apiError(error)
  }
}

export async function POST(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = siteSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Check the location details and try again.' }, { status: 400 })
    const workspace = await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin'])
    if (workspace.workspaceType === 'solo_operator') return NextResponse.json({ error: 'Solo workspaces do not use locations.' }, { status: 400 })
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: parsed.data.timezone })
    } catch {
      return NextResponse.json({ error: 'Enter a valid IANA time zone.' }, { status: 400 })
    }

    const [site] = await db.insert(sgSites).values({
      tenantId: workspace.tenantId,
      name: parsed.data.name,
      slug: `${parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'site'}-${randomBytes(3).toString('hex')}`,
      timezone: parsed.data.timezone,
      active: true,
    }).returning({ id: sgSites.id, name: sgSites.name, timezone: sgSites.timezone })
    if (!site) throw new Error('SITE_CREATE_FAILED')

    await db.insert(sgAuditLogs).values({
      tenantId: workspace.tenantId,
      actorUserId: userSession.id,
      actorType: 'user',
      action: 'site.created',
      resourceType: 'site',
      resourceId: site.id,
      traceId: randomUUID(),
      eventData: { timezone: site.timezone },
    })
    return NextResponse.json({ site }, { status: 201 })
  } catch (error) {
    return apiError(error)
  }
}
