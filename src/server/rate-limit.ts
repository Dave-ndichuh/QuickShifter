import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { sgRateLimitBuckets } from '@/lib/db/schema'

export async function consumeRateLimit(input: {
  tenantId: string
  bucketKey: string
  windowMs: number
  limit: number
}) {
  const now = new Date()
  const windowStart = new Date(Math.floor(now.getTime() / input.windowMs) * input.windowMs)
  const [bucket] = await db.insert(sgRateLimitBuckets).values({
    tenantId: input.tenantId,
    bucketKey: input.bucketKey,
    windowStart,
    requestCount: 1,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: [sgRateLimitBuckets.tenantId, sgRateLimitBuckets.bucketKey],
    set: {
      windowStart,
      requestCount: sql`CASE WHEN ${sgRateLimitBuckets.windowStart} = ${windowStart} THEN ${sgRateLimitBuckets.requestCount} + 1 ELSE 1 END`,
      updatedAt: now,
    },
  }).returning({ requestCount: sgRateLimitBuckets.requestCount })

  return Number(bucket?.requestCount ?? input.limit + 1) <= input.limit
}

export async function clearRateLimitBucket(tenantId: string, bucketKey: string) {
  await db.delete(sgRateLimitBuckets).where(and(
    eq(sgRateLimitBuckets.tenantId, tenantId),
    eq(sgRateLimitBuckets.bucketKey, bucketKey),
  ))
}
