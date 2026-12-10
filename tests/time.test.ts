import { describe, expect, it } from 'vitest'
import { localDateTimeToUtc, localWeekRange } from '@/server/time'

describe('workspace timezone handling', () => {
  it('rejects daylight-saving gaps and ambiguous wall times', () => {
    expect(localDateTimeToUtc('2026-03-08T02:30', 'America/Los_Angeles')).toBeNull()
    expect(localDateTimeToUtc('2026-11-01T01:30', 'America/Los_Angeles')).toBeNull()
  })

  it('uses a 167-hour local week across the spring clock change', () => {
    const week = localWeekRange(new Date('2026-03-05T12:00:00.000Z'), 'America/Los_Angeles')
    expect((week.end.getTime() - week.start.getTime()) / 3_600_000).toBe(167)
  })

  it('converts an unambiguous local date and time to UTC', () => {
    expect(localDateTimeToUtc('2026-12-14T09:30', 'America/Los_Angeles')?.toISOString()).toBe('2026-12-14T17:30:00.000Z')
  })
})
