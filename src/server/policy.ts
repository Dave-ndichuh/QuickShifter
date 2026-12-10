import { localDateKey, localWeekRange } from '@/server/time'

export type AssignmentWindow = { startsAt: Date; endsAt: Date }

export type CandidateProfile = {
  id: string
  active: boolean
  skills: string[]
  certifications: string[]
  maxWeeklyHours: number
  maxConsecutiveDays: number
}

export type SchedulingLimits = {
  maxWeeklyHours: number
  maxConsecutiveDays: number
  minimumRestHours: number
  overtimeApprovalHours: number
  defaultBufferMinutes: number
  soloWeeklyCapacityHours: number
}

export type SlotWindow = {
  startsAt: Date
  endsAt: Date
  workspaceTimezone: string
  workspaceType: string
  requiredSkills: string[]
  requiredCertifications?: string[]
}

export type CandidateAssessment = {
  eligible: boolean
  requiresApproval: boolean
  score: number
  scheduledHours: number
  consecutiveDays: number
  reasons: string[]
}

function normalize(values: string[]) {
  return new Set(values.map((value) => value.trim().toLocaleLowerCase()).filter(Boolean))
}

function localDayIndex(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

function hoursWithin(start: Date, end: Date, rangeStart: Date, rangeEnd: Date) {
  const overlap = Math.max(0, Math.min(end.getTime(), rangeEnd.getTime()) - Math.max(start.getTime(), rangeStart.getTime()))
  return overlap / 3_600_000
}

function consecutiveDaysAt(target: Date, existing: AssignmentWindow[], timezone: string) {
  const targetIndex = localDayIndex(localDateKey(target, timezone))
  const days = new Set(existing.map((assignment) => localDayIndex(localDateKey(assignment.startsAt, timezone))))
  days.add(targetIndex)
  let count = 1
  for (let day = targetIndex - 1; days.has(day); day -= 1) count += 1
  for (let day = targetIndex + 1; days.has(day); day += 1) count += 1
  return count
}

export function assessCandidate(input: {
  candidate: CandidateProfile
  policy: SchedulingLimits
  slot: SlotWindow
  existingAssignments: AssignmentWindow[]
}) : CandidateAssessment {
  const { candidate, policy, slot, existingAssignments } = input
  const reasons: string[] = []
  if (!candidate.active) reasons.push('Membership is inactive')

  const candidateSkills = normalize(candidate.skills)
  const missingSkills = slot.requiredSkills.filter((skill) => !candidateSkills.has(skill.trim().toLocaleLowerCase()))
  if (missingSkills.length) reasons.push(`Missing skills: ${missingSkills.join(', ')}`)
  const candidateCertifications = normalize(candidate.certifications)
  const missingCertifications = (slot.requiredCertifications ?? []).filter((certification) => !candidateCertifications.has(certification.trim().toLocaleLowerCase()))
  if (missingCertifications.length) reasons.push(`Missing certifications: ${missingCertifications.join(', ')}`)

  const week = localWeekRange(slot.startsAt, slot.workspaceTimezone)
  const slotHours = hoursWithin(slot.startsAt, slot.endsAt, week.start, week.end)
  const currentHours = existingAssignments.reduce(
    (total, assignment) => total + hoursWithin(assignment.startsAt, assignment.endsAt, week.start, week.end),
    0,
  )
  const scheduledHours = Math.round((currentHours + slotHours) * 100) / 100
  const weeklyLimit = Math.min(candidate.maxWeeklyHours, policy.maxWeeklyHours, slot.workspaceType === 'solo_operator' ? policy.soloWeeklyCapacityHours : Number.POSITIVE_INFINITY)
  if (scheduledHours > weeklyLimit) reasons.push(`Weekly limit exceeded (${scheduledHours.toFixed(1)}h / ${weeklyLimit}h)`)

  const requiredRestHours = policy.minimumRestHours + policy.defaultBufferMinutes / 60
  const hasRestConflict = existingAssignments.some((assignment) => {
    const beforeTarget = assignment.endsAt.getTime() <= slot.startsAt.getTime()
    const afterTarget = assignment.startsAt.getTime() >= slot.endsAt.getTime()
    if (!beforeTarget && !afterTarget) return true
    const gap = beforeTarget
      ? slot.startsAt.getTime() - assignment.endsAt.getTime()
      : assignment.startsAt.getTime() - slot.endsAt.getTime()
    return gap < requiredRestHours * 3_600_000
  })
  if (hasRestConflict) reasons.push(`Minimum rest buffer of ${requiredRestHours.toFixed(1)} hours is not met`)

  const consecutiveDays = consecutiveDaysAt(slot.startsAt, existingAssignments, slot.workspaceTimezone)
  const dayLimit = Math.min(candidate.maxConsecutiveDays, policy.maxConsecutiveDays)
  if (consecutiveDays > dayLimit) reasons.push(`Consecutive-day limit exceeded (${consecutiveDays} / ${dayLimit})`)

  const eligible = reasons.length === 0
  const requiresApproval = eligible && scheduledHours > policy.overtimeApprovalHours
  const loadRatio = weeklyLimit > 0 ? scheduledHours / weeklyLimit : 1
  const score = Math.max(0, Math.round((100 - loadRatio * 70 - consecutiveDays * 3) * 100) / 100)
  const summary = [`${scheduledHours.toFixed(1)}h scheduled this week`, `${consecutiveDays} consecutive day${consecutiveDays === 1 ? '' : 's'}`]
  if (missingSkills.length === 0) summary.unshift('Skills match')
  if (!hasRestConflict) summary.push('Rest buffer clear')

  return { eligible, requiresApproval, score, scheduledHours, consecutiveDays, reasons: eligible ? summary : reasons }
}
