import { randomBytes, randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgAuditLogs, sgWebhookCredentials } from '@/lib/db/schema'
import { apiError } from '@/server/http'
import { requireSessionUser, requireWorkspaceRole } from '@/server/identity'
import { encryptWebhookSecret } from '@/server/webhook-secrets'

const credentialSchema = z.object({ tenantId: z.string().uuid(), provider: z.enum(['generic', 'pos']) })

export async function POST(request: Request) {
  try {
    const userSession = await requireSessionUser()
    const parsed = credentialSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Select a valid workspace and event source.' }, { status: 400 })
    await requireWorkspaceRole(userSession.id, parsed.data.tenantId, ['owner', 'admin'])

    const secret = randomBytes(32).toString('base64url')
    const encryptedSecret = encryptWebhookSecret(secret)
    const traceId = randomUUID()
    const credential = await db.transaction(async (tx) => {
      await tx.update(sgWebhookCredentials).set({ revokedAt: new Date() }).where(and(
        eq(sgWebhookCredentials.tenantId, parsed.data.tenantId),
        eq(sgWebhookCredentials.provider, parsed.data.provider),
        isNull(sgWebhookCredentials.revokedAt),
      ))
      const [created] = await tx.insert(sgWebhookCredentials).values({
        tenantId: parsed.data.tenantId,
        provider: parsed.data.provider,
        encryptedSecret,
        keyVersion: 1,
      }).returning({ id: sgWebhookCredentials.id })
      await tx.insert(sgAuditLogs).values({
        tenantId: parsed.data.tenantId,
        actorUserId: userSession.id,
        actorType: 'user',
        action: 'webhook.credential_created',
        resourceType: 'webhook_credential',
        resourceId: created.id,
        traceId,
        eventData: { provider: parsed.data.provider },
      })
      return created
    })

    return NextResponse.json({
      credentialId: credential.id,
      secret,
      webhookPath: `/api/webhooks/${parsed.data.tenantId}`,
      signature: 'HMAC-SHA256(secret, timestamp + "." + rawRequestBody), sent in x-shiftsgarden-signature with x-shiftsgarden-timestamp.',
    }, { status: 201 })
  } catch (error) {
    return apiError(error)
  }
}
