import { NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    await db.execute(sql`SELECT 1`)
    return NextResponse.json({ status: 'ready', timestamp: new Date().toISOString() })
  } catch {
    return NextResponse.json({ status: 'unavailable' }, { status: 503 })
  }
}
