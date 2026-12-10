import { createHmac, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { sgWebhookCredentials, sgWebhookEvents } from '@/lib/db/schema'
import { enqueueAgentRun } from '@/server/create-run'
import { DomainError } from '@/server/scheduling'
import { consumeRateLimit } from '@/server/rate-limit'
import { stableJson } from '@/server/json'
import { decryptWebhookSecret } from '@/server/webhook-secrets'

const eventSchema = z.object({
  eventType: z.enum(['shift.no_show', 'demand.surge', 'coverage.gap', 'personal.focus_block']),
  shiftSlotId: z.string().uuid().optional(),
  note: z.string().trim().max(240).optional(),
  demandIndex: z.number().min(0).max(100).optional(),
}).strict()
const MAX_BODY_BYTES = 32_768
const MAX_CLOCK_SKEW_SECONDS = 300

export async function POST(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await context.params
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (contentLength > MAX_BODY_BYTES) return NextResponse.json({ error: 'Request is too large.' }, { status: 413 })

  const timestampHeader = request.headers.get('x-shiftsgarden-timestamp') ?? ''
  const signatureHeader = request.headers.get('x-shiftsgarden-signature') ?? ''
  const eventId = request.headers.get('x-event-id') ?? ''
  const timestamp = Number(timestampHeader)
  if (!Number.isInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > MAX_CLOCK_SKEW_SECONDS) {
    return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 })
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(eventId)) return NextResponse.json({ error: 'A valid x-event-id header is required.' }, { status: 400 })

  try {
    const rawBody = await request.text()
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) return NextResponse.json({ error: 'Request is too large.' }, { status: 413 })
    const parsed = eventSchema.safeParse(JSON.parse(rawBody))
    if (!parsed.success) return NextResponse.json({ error: 'Unsupported event payload.' }, { status: 400 })

    const [credential] = await db.select({ encryptedSecret: sgWebhookCredentials.encryptedSecret })
      .from(sgWebhookCredentials)
      .where(and(
        eq(sgWebhookCredentials.tenantId, tenantId),
        isNull(sgWebhookCredentials.revokedAt),
      ))
      .orderBy(desc(sgWebhookCredentials.createdAt))
      .limit(1)
    if (!credential) return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 })

    const secret = decryptWebhookSecret(credential.encryptedSecret)
    const supplied = signatureHeader.replace(/^sha256=/i, '')
    if (!/^[a-f0-9]{64}$/i.test(supplied)) return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 })
    const expected = createHmac('sha256', secret).update(`${timestampHeader}.${rawBody}`).digest()
    const received = Buffer.from(supplied, 'hex')
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 })
    }
    if (!await consumeRateLimit({ tenantId, bucketKey: 'verified-webhook', windowMs: 60_000, limit: 60 })) {
      return NextResponse.json({ error: 'Webhook rate limit exceeded.' }, { status: 429 })
    }

    const payload = parsed.data
    const [existing] = await db.select().from(sgWebhookEvents).where(and(
      eq(sgWebhookEvents.tenantId, tenantId),
      eq(sgWebhookEvents.idempotencyKey, eventId),
    )).limit(1)
    if (existing && (existing.eventType !== payload.eventType || stableJson(existing.payload) !== stableJson(payload))) {
      return NextResponse.json({ error: 'This x-event-id was already used for a different payload.' }, { status: 409 })
    }
    if (existing && existing.status !== 'rejected') return NextResponse.json({ accepted: true, duplicate: true }, { status: 202 })

    const event = existing
      ? existing
      : (await db.insert(sgWebhookEvents).values({
          tenantId,
          externalEventId: eventId,
          eventType: payload.eventType,
          idempotencyKey: eventId,
          payload: payload as Record<string, unknown>,
          status: 'received',
          signatureValid: true,
        }).onConflictDoNothing().returning())[0]
    if (!event) return NextResponse.json({ accepted: true, duplicate: true }, { status: 202 })

    try {
      const result = await enqueueAgentRun({
        tenantId,
        triggerEvent: payload.eventType,
        payload: { ...payload, webhookEventId: event.id },
        idempotencyKey: `webhook:${eventId}`,
        initiatedByUserId: null,
        actorType: 'webhook',
        webhookEventId: event.id,
      })
      await db.update(sgWebhookEvents).set({ status: 'queued' }).where(and(
        eq(sgWebhookEvents.id, event.id),
        eq(sgWebhookEvents.tenantId, tenantId),
      ))
      return NextResponse.json({ accepted: true, runId: result.run.id, duplicate: result.duplicate }, { status: 202 })
    } catch (error) {
      await db.update(sgWebhookEvents).set({ status: 'rejected' }).where(and(
        eq(sgWebhookEvents.id, event.id),
        eq(sgWebhookEvents.tenantId, tenantId),
      ))
      if (error instanceof DomainError && error.code === 'CREDITS_EXHAUSTED') {
        return NextResponse.json({ error: 'This workspace has no agent run credits available.' }, { status: 402 })
      }
      throw error
    }
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 })
    console.error(JSON.stringify({ event: 'webhook.ingestion_failed', tenant_id: tenantId, message: error instanceof Error ? error.message : 'unknown error' }))
    return NextResponse.json({ error: 'The webhook could not be accepted.' }, { status: 500 })
  }
}
