import { describe, expect, it } from 'vitest'
import { assessCandidate, type CandidateProfile, type SchedulingLimits, type SlotWindow } from '@/server/policy'

const policy: SchedulingLimits = {
  maxWeeklyHours: 40,
  maxConsecutiveDays: 6,
  minimumRestHours: 10,
  overtimeApprovalHours: 40,
  defaultBufferMinutes: 15,
  soloWeeklyCapacityHours: 40,
}

const candidate: CandidateProfile = {
  id: 'member-1',
  active: true,
  skills: ['barista', 'closing'],
  certifications: ['food safety'],
  maxWeeklyHours: 40,
  maxConsecutiveDays: 6,
}

const slot: SlotWindow = {
  startsAt: new Date('2026-12-14T18:00:00.000Z'),
  endsAt: new Date('2026-12-14T22:00:00.000Z'),
  workspaceTimezone: 'UTC',
  workspaceType: 'business_team',
  requiredSkills: ['barista'],
  requiredCertifications: ['food safety'],
}

describe('assessCandidate', () => {
  it('allows a candidate who satisfies hard constraints', () => {
    const result = assessCandidate({ candidate, policy, slot, existingAssignments: [] })
    expect(result.eligible).toBe(true)
    expect(result.requiresApproval).toBe(false)
    expect(result.reasons).toContain('Skills match')
  })

  it('blocks missing skills and certifications', () => {
    const result = assessCandidate({
      candidate: { ...candidate, skills: [], certifications: [] },
      policy,
      slot,
      existingAssignments: [],
    })
    expect(result.eligible).toBe(false)
    expect(result.reasons.join(' ')).toContain('Missing skills')
    expect(result.reasons.join(' ')).toContain('Missing certifications')
  })

  it('blocks assignments inside the required rest interval', () => {
    const result = assessCandidate({
      candidate,
      policy,
      slot,
      existingAssignments: [{ startsAt: new Date('2026-12-14T06:00:00.000Z'), endsAt: new Date('2026-12-14T08:00:00.000Z') }],
    })
    expect(result.eligible).toBe(false)
    expect(result.reasons.join(' ')).toContain('Minimum rest buffer')
  })

  it('requires approval when an eligible assignment crosses the overtime threshold', () => {
    const existingAssignments = [14, 15, 16, 17].map((day) => ({
      startsAt: new Date(Date.UTC(2026, 11, day, 8)),
      endsAt: new Date(Date.UTC(2026, 11, day, 17)),
    }))
    const result = assessCandidate({
      candidate: { ...candidate, maxWeeklyHours: 48 },
      policy: { ...policy, maxWeeklyHours: 48, overtimeApprovalHours: 40 },
      slot: {
        ...slot,
        startsAt: new Date('2026-12-18T08:00:00.000Z'),
        endsAt: new Date('2026-12-18T14:00:00.000Z'),
      },
      existingAssignments,
    })
    expect(result.eligible).toBe(true)
    expect(result.scheduledHours).toBe(42)
    expect(result.requiresApproval).toBe(true)
  })

  it('blocks the seventh consecutive local workday', () => {
    const existingAssignments = [14, 15, 16, 17, 18, 19].map((day) => ({
      startsAt: new Date(Date.UTC(2026, 11, day, 8)),
      endsAt: new Date(Date.UTC(2026, 11, day, 10)),
    }))
    const result = assessCandidate({
      candidate,
      policy,
      slot: {
        ...slot,
        startsAt: new Date('2026-12-20T12:00:00.000Z'),
        endsAt: new Date('2026-12-20T14:00:00.000Z'),
      },
      existingAssignments,
    })
    expect(result.eligible).toBe(false)
    expect(result.reasons.join(' ')).toContain('Consecutive-day limit exceeded')
  })
})
