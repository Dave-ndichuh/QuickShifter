import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import pg from 'pg'

const { Pool } = pg
const connectionString = process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL

if (!connectionString) {
  throw new Error('Set NEON_DATABASE_URL or POSTGRES_URL before running migrations.')
}

const pool = new Pool({ connectionString, max: 1 })

async function migrate() {
  const client = await pool.connect()
  try {
    const migrationDirectory = resolve(process.cwd(), 'migrations')
    const migrationFiles = (await readdir(migrationDirectory))
      .filter((file) => /^\d+_.+\.sql$/.test(file))
      .sort()
    const appliedVersions = new Set()

    try {
      const result = await client.query('SELECT version FROM sg_schema_migrations')
      for (const row of result.rows) appliedVersions.add(Number(row.version))
    } catch (error) {
      if (error?.code !== '42P01') throw error
    }

    for (const file of migrationFiles) {
      const version = Number(file.match(/^(\d+)_/)?.[1])
      if (appliedVersions.has(version)) continue

      await client.query('BEGIN')
      try {
        await client.query(await readFile(join(migrationDirectory, file), 'utf8'))
        await client.query('COMMIT')
        appliedVersions.add(version)
        console.info(JSON.stringify({ event: 'database.migration_applied', version, file }))
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    client.release()
  }
}

migrate()
  .catch((error) => {
    console.error(JSON.stringify({ event: 'database.migration_failed', message: error instanceof Error ? error.message : 'unknown error' }))
    process.exitCode = 1
  })
  .finally(() => pool.end())
