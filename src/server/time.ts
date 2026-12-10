type LocalDateParts = { year: number; month: number; day: number }
type LocalDateTimeParts = LocalDateParts & { hour: number; minute: number }

function getParts(date: Date, timezone: string): LocalDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
  }
}

function dateKey(parts: LocalDateParts) {
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

function shiftLocalDate(parts: LocalDateParts, days: number): LocalDateParts {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days))
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() }
}

export function localDateTimeToUtc(value: string, timezone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null
  const target: LocalDateTimeParts = {
    year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4]), minute: Number(match[5]),
  }
  const targetWall = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute)
  const validDate = new Date(targetWall)
  if (
    validDate.getUTCFullYear() !== target.year || validDate.getUTCMonth() + 1 !== target.month ||
    validDate.getUTCDate() !== target.day || target.hour > 23 || target.minute > 59
  ) return null

  const offsets = new Set<number>()
  for (const hours of [-36, -12, 0, 12, 36]) {
    const sample = new Date(targetWall + hours * 60 * 60 * 1000)
    const local = getParts(sample, timezone)
    const representedAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute)
    offsets.add(representedAsUtc - sample.getTime())
  }

  const candidates = [...offsets]
    .map((offset) => new Date(targetWall - offset))
    .filter((candidate) => {
      const actual = getParts(candidate, timezone)
      return actual.year === target.year && actual.month === target.month && actual.day === target.day &&
        actual.hour === target.hour && actual.minute === target.minute
    })

  if (candidates.length !== 1) return null
  return candidates[0]
}

export function localWeekRange(now: Date, timezone: string) {
  const current = getParts(now, timezone)
  const weekday = new Date(Date.UTC(current.year, current.month - 1, current.day)).getUTCDay()
  const monday = shiftLocalDate(current, -((weekday + 6) % 7))
  const nextMonday = shiftLocalDate(monday, 7)
  const start = localDateTimeToUtc(`${dateKey(monday)}T00:00`, timezone)
  const end = localDateTimeToUtc(`${dateKey(nextMonday)}T00:00`, timezone)
  if (!start || !end) throw new Error('Unable to resolve workspace week boundaries.')
  return { start, end, monday }
}

export function localDateKey(date: Date, timezone: string) {
  return dateKey(getParts(date, timezone))
}

export function localWeekdayDate(monday: LocalDateParts, offset: number) {
  return shiftLocalDate(monday, offset)
}

export function localDayStart(date: LocalDateParts, timezone: string) {
  return localDateTimeToUtc(`${dateKey(date)}T00:00`, timezone)
}
