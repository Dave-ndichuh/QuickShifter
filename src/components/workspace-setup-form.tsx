'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, Building2, BriefcaseBusiness, UserRound } from 'lucide-react'

const types = [
  { value: 'organization_multi_site', title: 'Multi-site organization', copy: 'Coordinate locations, roles, and coverage across sites.', icon: Building2 },
  { value: 'business_team', title: 'Growing business', copy: 'Balance coverage, hours, and fair team rotations.', icon: BriefcaseBusiness },
  { value: 'solo_operator', title: 'Solo operator', copy: 'Protect focus time, client buffers, and recovery blocks.', icon: UserRound },
] as const

export function WorkspaceSetupForm() {
  const router = useRouter()
  const [workspaceType, setWorkspaceType] = useState<(typeof types)[number]['value']>('business_team')
  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState('UTC')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)

    try {
      const response = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, workspaceType, timezone }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Unable to create workspace. Check the details and try again.')
      router.replace(`/app?tenantId=${encodeURIComponent(result.workspace.id)}`)
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to create workspace.')
      setPending(false)
    }
  }

  return (
    <form className="form-stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor="workspace-name">Workspace name</label>
        <input id="workspace-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="e.g. Northstar Studio" />
      </div>
      <fieldset className="field workspace-options">
        <legend>How do you work?</legend>
        <div className="workspace-types">
          {types.map(({ value, title, copy, icon: Icon }) => (
            <label className="workspace-type" key={value}>
              <input type="radio" name="workspace-type" value={value} checked={workspaceType === value} onChange={() => setWorkspaceType(value)} />
              <Icon size={17} aria-hidden="true" />
              <strong>{title}</strong>
              <span>{copy}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="timezone">Workspace time zone</label>
        <input id="timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} required maxLength={80} placeholder="America/Los_Angeles" />
        <span className="field-help">Use an IANA zone, such as America/Chicago or Europe/London.</span>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button button-primary" type="submit" disabled={pending}>
        {pending ? 'Creating workspace…' : 'Create workspace'} <ArrowRight size={16} aria-hidden="true" />
      </button>
    </form>
  )
}
