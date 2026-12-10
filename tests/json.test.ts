import { describe, expect, it } from 'vitest'
import { stableJson } from '@/server/json'

describe('stable JSON serialization', () => {
  it('compares object payloads independently of key order', () => {
    expect(stableJson({ event: 'coverage.gap', payload: { site: 'west', shift: 3 } }))
      .toBe(stableJson({ payload: { shift: 3, site: 'west' }, event: 'coverage.gap' }))
  })

  it('preserves array order when hashing request payloads', () => {
    expect(stableJson({ skills: ['closing', 'first aid'] }))
      .not.toBe(stableJson({ skills: ['first aid', 'closing'] }))
  })
})
