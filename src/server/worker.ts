import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { and, asc, eq, lt, lte, or, sql } from 'drizzle-orm'
import { db, pool } from '@/lib/db'
import { sgAgentRuns, sgAuditLogs, sgBillingUsageLedger, sgDeadLetters, sgQueueJobs, sgShiftOffers, sgWebhookEvents, sgWorkspaceSubscriptions } from '@/lib/db/schema'
import { evaluateAgentRun } from '@/server/agent'

const workerId = randomUUID()
const pollMs = Math.min(10_000, Math.max(250, Number(process.env.WORKER_POLL_INTERVAL_MS ?? 1000)))
const leaseMs = 60_000
let stopping = false

async function claimNextJob() {
  return db.transaction(async (tx) => {
    const now = new Date()
    const [job] = await tx.select().from(sgQueueJobs).where(or(
      and(eq(sgQueueJobs.status, 'available'), lte(sgQueueJobs.runAfter, now)),
      and(eq(sgQueueJobs.status, 'leased'), lt(sgQueueJobs.lockedUntil, now)),
    )).orderBy(asc(sgQueueJobs.runAfter)).for('update', { skipLocked: true }).limit(1)
    if (!job) return null

    const [leased] = await tx.update(sgQueueJobs).set({
      status: 'leased',
      attempts: job.attempts + 1,
      lockedUntil: new Date(now.getTime() + leaseMs),
      lockedBy: workerId,
      updatedAt: now,
    }).where(eq(sgQueueJobs.id, job.id)).returning()
    return leased ?? null
  })
}

async function processJob(job: NonNullable<Awaited<ReturnType<typeof claimNextJob>>>) {
  if (job.jobType !== 'agent.evaluate') throw new Error(`Unsupported job type: ${job.jobType}`)
  const runId = typeof job.payload.runId === 'string' ? job.payload.runId : null
  if (!runId) throw new Error('Agent evaluation job is missing its run identifier.')

  await evaluateAgentRun(runId, job.tenantId)
  const webhookEventId = typeof job.payload.webhookEventId === 'string' ? job.payload.webhookEventId : null
  if (webhookEventId) {
    await db.update(sgWebhookEvents).set({ status: 'processed', processedAt: new Date() }).where(and(
      eq(sgWebhookEvents.id, webhookEventId),
      eq(sgWebhookEvents.tenantId, job.tenantId),
    ))
  }
}

async function refundRunCredit(tenantId: string, runId: string, tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  const [refund] = await tx.insert(sgBillingUsageLedger).values({
    tenantId,
    agentRunId: runId,
    idempotencyKey: `agent-credit-refund:${runId}`,
    entryType: 'refund',
    creditsDelta: 1,
    spendDeltaCents: 0,
    reference: 'queue_retry_exhausted',
    details: {},
  }).onConflictDoNothing().returning({ id: sgBillingUsageLedger.id })
  if (refund) {
    await tx.update(sgWorkspaceSubscriptions).set({
      creditsRemaining: sql`LEAST(${sgWorkspaceSubscriptions.monthlyRunCredits}, ${sgWorkspaceSubscriptions.creditsRemaining} + 1)`,
      updatedAt: new Date(),
    }).where(eq(sgWorkspaceSubscriptions.tenantId, tenantId))
  }
}

async function failOrRetry(job: NonNullable<Awaited<ReturnType<typeof claimNextJob>>>, error: unknown) {
  const message = (error instanceof Error ? error.message : 'Unknown worker failure').slice(0, 500)
  const runId = typeof job.payload.runId === 'string' ? job.payload.runId : null
  const traceId = typeof job.payload.traceId === 'string' ? job.payload.traceId : randomUUID()

  if (job.attempts < job.maxAttempts) {
    const backoff = Math.min(15 * 60_000, 1000 * 2 ** Math.max(0, job.attempts - 1))
    const jitter = Math.floor(Math.random() * Math.min(backoff * 0.2, 3000))
    await db.update(sgQueueJobs).set({
      status: 'available',
      runAfter: new Date(Date.now() + backoff + jitter),
      lockedUntil: null,
      lockedBy: null,
      lastError: message,
      updatedAt: new Date(),
    }).where(and(eq(sgQueueJobs.id, job.id), eq(sgQueueJobs.lockedBy, workerId)))
    console.warn(JSON.stringify({ event: 'queue.job_retry', tenant_id: job.tenantId, run_id: runId, trace_id: traceId, attempt: job.attempts, error: message }))
    return
  }

  await db.transaction(async (tx) => {
    await tx.update(sgQueueJobs).set({ status: 'dead', lockedUntil: null, lockedBy: null, lastError: message, updatedAt: new Date() })
      .where(and(eq(sgQueueJobs.id, job.id), eq(sgQueueJobs.lockedBy, workerId)))
    await tx.insert(sgDeadLetters).values({
      tenantId: job.tenantId,
      queueJobId: job.id,
      payload: job.payload,
      lastError: message,
      attempts: job.attempts,
    }).onConflictDoNothing()

    if (runId) {
      await tx.update(sgAgentRuns).set({
        state: 'failed',
        updatedAt: new Date(),
        decisionLog: sql`${sgAgentRuns.decisionLog} || ${JSON.stringify([{ stage: 'worker_failed', at: new Date().toISOString(), error: message }])}::jsonb`,
      }).where(and(eq(sgAgentRuns.id, runId), eq(sgAgentRuns.tenantId, job.tenantId)))
      await refundRunCredit(job.tenantId, runId, tx)
    }
    await tx.insert(sgAuditLogs).values({
      tenantId: job.tenantId,
      actorType: 'system',
      action: 'queue.job_dead_lettered',
      resourceType: 'queue_job',
      resourceId: job.id,
      runId,
      traceId,
      eventData: { attempts: job.attempts, error: message },
    })
  })
  console.error(JSON.stringify({ event: 'queue.job_dead_lettered', tenant_id: job.tenantId, run_id: runId, trace_id: traceId, attempt: job.attempts, error: message }))
}

async function expireOffers() {
  const expired = await db.update(sgShiftOffers).set({ status: 'expired', respondedAt: new Date() })
    .where(and(eq(sgShiftOffers.status, 'offered'), lt(sgShiftOffers.expiresAt, new Date())))
    .returning({ tenantId: sgShiftOffers.tenantId, runId: sgShiftOffers.agentRunId })
  const affectedRuns = new Map<string, { tenantId: string; runId: string }>()
  for (const item of expired) affectedRuns.set(item.runId, item)

  for (const item of affectedRuns.values()) {
    const [remaining] = await db.select({ count: sql<number>`count(*)::int` }).from(sgShiftOffers).where(and(
      eq(sgShiftOffers.tenantId, item.tenantId),
      eq(sgShiftOffers.agentRunId, item.runId),
      eq(sgShiftOffers.status, 'offered'),
    ))
    if (Number(remaining?.count ?? 0) === 0) {
      await db.update(sgAgentRuns).set({ state: 'escalated', updatedAt: new Date() }).where(and(
        eq(sgAgentRuns.id, item.runId),
        eq(sgAgentRuns.tenantId, item.tenantId),
        eq(sgAgentRuns.state, 'awaiting_confirmation'),
      ))
    }
  }
}

async function runLoop() {
  let lastSweep = 0
  while (!stopping) {
    if (Date.now() - lastSweep > 30_000) {
      await expireOffers().catch((error) => console.error(JSON.stringify({ event: 'worker.expiry_sweep_failed', message: error instanceof Error ? error.message : 'unknown error' })))
      lastSweep = Date.now()
    }
    const job = await claimNextJob()
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, pollMs))
      continue
    }
    const traceId = typeof job.payload.traceId === 'string' ? job.payload.traceId : randomUUID()
    console.info(JSON.stringify({ event: 'queue.job_started', tenant_id: job.tenantId, run_id: job.payload.runId ?? null, trace_id: traceId, attempt: job.attempts }))
    try {
      await processJob(job)
      await db.update(sgQueueJobs).set({ status: 'completed', lockedUntil: null, lockedBy: null, lastError: null, updatedAt: new Date() })
        .where(and(eq(sgQueueJobs.id, job.id), eq(sgQueueJobs.lockedBy, workerId)))
      console.info(JSON.stringify({ event: 'queue.job_completed', tenant_id: job.tenantId, run_id: job.payload.runId ?? null, trace_id: traceId }))
    } catch (error) {
      await failOrRetry(job, error)
    }
  }
}

const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001)
if (!Number.isInteger(healthPort) || healthPort < 1024 || healthPort > 65535) throw new Error('WORKER_HEALTH_PORT must be an available non-privileged port.')

const healthServer = createServer(async (request, response) => {
  if (request.url !== '/health') {
    response.writeHead(404).end()
    return
  }
  try {
    await db.execute(sql`SELECT 1`)
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ready' }))
  } catch {
    response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'unavailable' }))
  }
})

healthServer.listen(healthPort, '0.0.0.0', () => {
  console.info(JSON.stringify({ event: 'worker.ready', worker_id: workerId, port: healthPort, poll_ms: pollMs }))
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopping = true
    healthServer.close(() => void pool.end())
  })
}

runLoop().catch(async (error) => {
  console.error(JSON.stringify({ event: 'worker.fatal', message: error instanceof Error ? error.message : 'unknown error' }))
  stopping = true
  healthServer.close()
  await pool.end()
  process.exitCode = 1
})
