import { NextResponse } from 'next/server'
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgShiftAssignments, sgShiftSlots, sgSites, sgTenantMemberships, user } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { getWorkspaceForUser, requireSessionUser, requireWorkspaceRole } from '@/server/identity'
import { localDateTimeToUtc, localWeekRange } from '@/server/time'
import { consumeRateLimit } from '@/server/rate-limit'
import { randomUUID } from 'node:crypto'

const createShiftSchema = z.object({
  tenantId: z.string().uuid(),
  siteId: z.string().uuid().optional(),
  title: z.string().trim().min(2).max(100),
  kind: z.enum(['fixed', 'split', 'on_call', 'focus_block', 'client_buffer']),
  startsLocal: z.string().min(16).max(16),
  endsLocal: z.string().min(16).max(16),
  capacity: z.number().int().min(1).max(50).default(1),
  requiredSkills: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
})

export async function GET(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const tenantId = new URL(request.url).searchParams.get('tenantId') ?? undefined
    const workspace = tenantId
      ? await requireWorkspaceRole(userSession.id, tenantId, ['owner', 'admin', 'manager', 'member'])
      : await getWorkspaceForUser(userSession.id)
    if (!workspace) return NextResponse.json({ error: 'Create a workspace to view its schedule.' }, { status: 404 })

    const week = localWeekRange(new Date(), workspace.timezone)
    const slots = await db.select().from(sgShiftSlots).where(and(
      eq(sgShiftSlots.tenantId, workspace.tenantId),
      gte(sgShiftSlots.startsAt, week.start),
      lt(sgShiftSlots.startsAt, week.end),
    )).orderBy(asc(sgShiftSlots.startsAt))

    const siteIds = slots.map((slot) => slot.siteId).filter((id): id is string => Boolean(id))
    const sites = siteIds.length
      ? await db.select({ id: sgSites.id, name: sgSites.name }).from(sgSites).where(and(
          eq(sgSites.tenantId, workspace.tenantId),
          inArray(sgSites.id, siteIds),
        ))
      : []
    const siteNames = new Map(sites.map((site) => [site.id, site.name]))
    const assignments = slots.length
      ? await db.select({
          slotId: sgShiftAssignments.shiftSlotId,
          assignmentId: sgShiftAssignments.id,
          membershipId: sgShiftAssignments.membershipId,
          status: sgShiftAssignments.status,
          name: user.name,
        }).from(sgShiftAssignments)
          .innerJoin(sgTenantMemberships, and(
            eq(sgShiftAssignments.membershipId, sgTenantMemberships.id),
            eq(sgShiftAssignments.tenantId, sgTenantMemberships.tenantId),
          ))
          .innerJoin(user, eq(sgTenantMemberships.userId, user.id))
          .where(and(
            eq(sgShiftAssignments.tenantId, workspace.tenantId),
            eq(sgShiftAssignments.status, 'confirmed'),
            inArray(sgShiftAssignments.shiftSlotId, slots.map((slot) => slot.id)),
          ))
      : []

    return NextResponse.json({
      week: { start: week.start.toISOString(), end: week.end.toISOString() },
      slots: slots.map((slot) => ({ ...slot, siteName: slot.siteId ? siteNames.get(slot.siteId) ?? null : null, assignments: assignments.filter((assignment) => assignment.slotId === slot.id) })),
    })
  } catch (error) {
    return apiError(error)
  }
}

export async function POST(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = createShiftSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Check the shift details and try again.' }, { status: 400 })
    const workspace = await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin', 'manager'])
    if (!await consumeRateLimit({ tenantId: workspace.tenantId, bucketKey: `schedule-create:${userSession.id}`, windowMs: 60_000, limit: 60 })) {
      return NextResponse.json({ error: 'Too many schedule updates. Try again in a minute.' }, { status: 429 })
    }
    let siteId: string | null = parsed.data.siteId ?? null
    if (workspace.workspaceType === 'solo_operator' && siteId) return NextResponse.json({ error: 'Solo workspaces do not use locations.' }, { status: 400 })
    if (workspace.workspaceType !== 'solo_operator') {
      const [site] = await db.select({ id: sgSites.id }).from(sgSites).where(and(
        eq(sgSites.tenantId, workspace.tenantId),
        eq(sgSites.active, true),
        ...(siteId ? [eq(sgSites.id, siteId)] : []),
      )).orderBy(asc(sgSites.createdAt)).limit(1)
      if (!site) return NextResponse.json({ error: 'Choose an active location for this shift.' }, { status: 400 })
      siteId = site.id
    }
    const startsAt = localDateTimeToUtc(parsed.data.startsLocal, workspace.timezone)
    const endsAt = localDateTimeToUtc(parsed.data.endsLocal, workspace.timezone)
    if (!startsAt || !endsAt) return NextResponse.json({ error: 'That local time is invalid or falls inside a daylight-saving gap.' }, { status: 400 })
    if (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > 24 * 60 * 60 * 1000) {
      return NextResponse.json({ error: 'A shift must have a valid duration of no more than 24 hours.' }, { status: 400 })
    }
    if (startsAt.getTime() < Date.now() - 60_000) return NextResponse.json({ error: 'New shifts must start in the future.' }, { status: 400 })

    const [slot] = await db.transaction(async (tx) => {
      const [created] = await tx.insert(sgShiftSlots).values({
        tenantId: workspace.tenantId,
        siteId,
        title: parsed.data.title,
        kind: parsed.data.kind,
        startsAt,
        endsAt,
        workspaceTimezone: workspace.timezone,
        capacity: parsed.data.capacity,
        requiredSkills: parsed.data.requiredSkills,
        status: 'open',
        version: 1,
        createdByUserId: userSession.id,
      }).returning()
      if (!created) throw new Error('SHIFT_CREATE_FAILED')
      await tx.insert(sgAuditLogs).values({
        tenantId: workspace.tenantId,
        actorUserId: userSession.id,
        actorType: 'user',
        action: 'shift.created',
        resourceType: 'shift_slot',
        resourceId: created.id,
        traceId: randomUUID(),
        eventData: { kind: created.kind, startsAt: startsAt.toISOString(), siteId },
      })
      return [created]
    })

    return NextResponse.json({ slot }, { status: 201 })
  } catch (error) {
    return apiError(error)
  }
}
