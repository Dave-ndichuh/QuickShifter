import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

const connectionString = process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL

if (!connectionString) {
  throw new Error('NEON_DATABASE_URL is required to connect ShiftsGarden to Postgres.')
}

export const pool = new Pool({
  connectionString,
  max: process.env.NODE_ENV === 'development' ? 5 : 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
})

export const db = drizzle(pool, { schema })
