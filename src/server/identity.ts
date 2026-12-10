import { headers } from 'next/headers'
import { and, asc, eq } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { sgTenantMemberships, sgTenants } from '@/lib/db/schema'

export async function getSessionUser() {
  const session = await auth.api.getSession({ headers: await headers() })
  return session?.user ?? null
}

export async function requireSessionUser() {
  const user = await getSessionUser()
  if (!user) throw new Error('UNAUTHORIZED')
  return user
}

export async function getWorkspacesForUser(userId: string) {
  return db
    .select({
      tenantId: sgTenants.id,
      name: sgTenants.name,
      slug: sgTenants.slug,
      workspaceType: sgTenants.workspaceType,
      timezone: sgTenants.timezone,
      membershipId: sgTenantMemberships.id,
      role: sgTenantMemberships.role,
    })
    .from(sgTenantMemberships)
    .innerJoin(sgTenants, eq(sgTenantMemberships.tenantId, sgTenants.id))
    .where(and(eq(sgTenantMemberships.userId, userId), eq(sgTenantMemberships.active, true)))
    .orderBy(asc(sgTenantMemberships.createdAt))
}

export async function getWorkspaceForUser(userId: string, tenantId?: string) {
  const filters = [eq(sgTenantMemberships.userId, userId), eq(sgTenantMemberships.active, true)]
  if (tenantId) filters.push(eq(sgTenantMemberships.tenantId, tenantId))

  const [workspace] = await db
    .select({
      tenantId: sgTenants.id,
      name: sgTenants.name,
      slug: sgTenants.slug,
      workspaceType: sgTenants.workspaceType,
      timezone: sgTenants.timezone,
      membershipId: sgTenantMemberships.id,
      role: sgTenantMemberships.role,
    })
    .from(sgTenantMemberships)
    .innerJoin(sgTenants, eq(sgTenantMemberships.tenantId, sgTenants.id))
    .where(and(...filters))
    .orderBy(asc(sgTenantMemberships.createdAt))
    .limit(1)

  return workspace ?? null
}

export async function requireWorkspaceRole(
  userId: string,
  tenantId: string,
  allowedRoles: readonly string[],
) {
  const workspace = await getWorkspaceForUser(userId, tenantId)
  if (!workspace || !allowedRoles.includes(workspace.role)) throw new Error('FORBIDDEN')
  return workspace
}
