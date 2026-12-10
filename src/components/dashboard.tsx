'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Activity,
  ArrowRight,
  CalendarDays,
  CalendarPlus,
  Check,
  Clock3,
  LogOut,
  Plus,
  ShieldCheck,
  Sparkles,
  Users,
  Webhook,
} from 'lucide-react'
import { authClient } from '@/lib/auth-client'

type Workspace = {
  tenantId: string
  name: string
  slug: string
  workspaceType: string
  timezone: string
  membershipId: string
  role: string
}

type Slot = {
  id: string
  siteId: string | null
  siteName: string | null
  title: string
  kind: string
  startsAt: string
  endsAt: string
  timezone: string
  capacity: number
  filledCount: number
  status: string
  requiredSkills: string[]
  assignments: Array<{ memberId: string; name: string; status: string }>
}

type Offer = {
  id: string
  rank: number
  score: string
  rationale: Record<string, unknown>
  status: string
  expiresAt: string
  membershipId: string
  memberName: string
}

type Policy = {
  automationMode: string
  maxWeeklyHours: number
  maxConsecutiveDays: number
  minimumRestHours: number
  overtimeApprovalHours: number
  spendApprovalCents: number
  defaultBufferMinutes: number
  soloWeeklyCapacityHours: number
  requiredCertifications: string[]
}

type AgentRun = {
  id: string
  triggerEvent: string
  state: string
  createdAt: string
  decisionLog: Array<Record<string, unknown>>
  offers: Offer[]
}

type Props = {
  user: { id: string; name: string; email: string }
  workspace: Workspace
  workspaces: Array<{ tenantId: string; name: string; workspaceType: string }>
  week: { start: string; end: string; monday: { year: number; month: number; day: number } }
  slots: Slot[]
  members: Array<{ membershipId: string; userId: string; name: string; role: string }>
  sites: Array<{ id: string; name: string; timezone: string }>
  policy: Policy
  runs: AgentRun[]
  auditLogs: Array<{ id: string; action: string; resourceType: string; actorType: string; createdAt: string }>
  deadLetters: Array<{ id: string; jobType: string; attempts: number; failedAt: string }>
  metrics: { pendingJobs: number; oldestQueueAgeSeconds: number; deadLetterDepth: number; blockedAssignmentConflicts: number; averageFirstOfferMs: number; measuredRuns: number } | null
  subscription: { creditsRemaining: number; spendCapCents: number; spendUsedCents: number } | null
}

const HOURS = Array.from({ length: 15 }, (_, index) => index + 6)
const TRIGGERS = [
  { event: 'coverage.gap', label: 'Find coverage' },
  { event: 'shift.no_show', label: 'No-show response' },
  { event: 'demand.surge', label: 'Demand surge' },
] as const

function localDayKey(isoDate: string, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(isoDate))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function dayKeyFromParts(parts: { year: number; month: number; day: number }, offset: number) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset, 12))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function hourInZone(isoDate: string, timezone: string) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(isoDate)))
}

function timeLabel(isoDate: string, timezone: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(isoDate))
}

function dayLabel(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day, 12))
  return {
    weekday: new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(date),
    day: new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: 'UTC' }).format(date),
  }
}

function relativeTime(isoDate: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 60_000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function initials(name: string) {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'SG'
}

function displayEvent(value: string) {
  return value.replaceAll('.', ' ').replaceAll('_', ' ')
}

export function Dashboard({ user, workspace, workspaces, auditLogs, deadLetters, metrics, week, slots, members, sites, policy, runs, subscription }: Props) {
  const router = useRouter()
  const [showShiftForm, setShowShiftForm] = useState(false)
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [shiftTitle, setShiftTitle] = useState('')
  const [shiftKind, setShiftKind] = useState('fixed')
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '')
  const [newSiteName, setNewSiteName] = useState('')
  const [newSiteTimezone, setNewSiteTimezone] = useState(workspace.timezone)
  const [startsLocal, setStartsLocal] = useState('')
  const [endsLocal, setEndsLocal] = useState('')
  const [capacity, setCapacity] = useState('1')
  const [skills, setSkills] = useState('')
  const [spendCap, setSpendCap] = useState((subscription?.spendCapCents ?? 0) / 100)
  const [automationMode, setAutomationMode] = useState(policy.automationMode)
  const [maxWeeklyHours, setMaxWeeklyHours] = useState(policy.maxWeeklyHours)
  const [maxConsecutiveDays, setMaxConsecutiveDays] = useState(policy.maxConsecutiveDays)
  const [minimumRestHours, setMinimumRestHours] = useState(policy.minimumRestHours)
  const [overtimeApprovalHours, setOvertimeApprovalHours] = useState(policy.overtimeApprovalHours)
  const [defaultBufferMinutes, setDefaultBufferMinutes] = useState(policy.defaultBufferMinutes)
  const [spendApproval, setSpendApproval] = useState(policy.spendApprovalCents / 100)
  const [requiredCertifications, setRequiredCertifications] = useState(policy.requiredCertifications.join(', '))
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)
  const [createdWebhookUrl, setCreatedWebhookUrl] = useState<string | null>(null)

  const dayColumns = useMemo(() => Array.from({ length: 7 }, (_, index) => {
    const key = dayKeyFromParts(week.monday, index)
    return { key, ...dayLabel(key) }
  }), [week.monday])
  const openCount = slots.filter((slot) => ['open', 'partially_filled'].includes(slot.status)).length
  const manager = ['owner', 'admin', 'manager'].includes(workspace.role)
  const canManageSites = ['owner', 'admin'].includes(workspace.role)
  const canManagePolicy = ['owner', 'admin'].includes(workspace.role)
  const firstOpenSlot = slots.find((slot) => ['open', 'partially_filled'].includes(slot.status))
  const inGrid = slots.filter((slot) => hourInZone(slot.startsAt, workspace.timezone) >= 6 && hourInZone(slot.startsAt, workspace.timezone) <= 20)
  const outsideGrid = slots.filter((slot) => !inGrid.includes(slot))
  const memberNames = new Map(members.map((member) => [member.membershipId, member.name]))

  async function signOut() {
    await authClient.signOut()
    router.replace('/')
    router.refresh()
  }

  async function createShift(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPendingAction('shift')
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: workspace.tenantId,
          ...(siteId ? { siteId } : {}),
          title: shiftTitle,
          kind: shiftKind,
          startsLocal,
          endsLocal,
          capacity: Number(capacity),
          requiredSkills: skills.split(',').map((skill) => skill.trim()).filter(Boolean),
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not create this shift.')
      setShowShiftForm(false)
      setShiftTitle('')
      setNotice('Shift added to this week.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create this shift.')
    } finally {
      setPendingAction(null)
    }
  }

  async function triggerAgent(eventType: string) {
    setPendingAction(eventType)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/agent-runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          tenantId: workspace.tenantId,
          triggerEvent: eventType,
          payload: firstOpenSlot ? { shiftSlotId: firstOpenSlot.id } : {},
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not start an agent run.')
      setNotice(result.duplicate ? 'This event was already submitted.' : 'Agent run queued. It will appear here when evaluated.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start an agent run.')
    } finally {
      setPendingAction(null)
    }
  }

  async function approveOffer(runId: string, offerId: string) {
    setPendingAction(offerId)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(`/api/agent-runs/${runId}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId, offerId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not approve this match.')
      setNotice('The match passed policy checks and is now assigned.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not approve this match.')
    } finally {
      setPendingAction(null)
    }
  }

  async function claimShift(shiftSlotId: string) {
    setPendingAction(`claim:${shiftSlotId}`)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/shift-claims', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ tenantId: workspace.tenantId, shiftSlotId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not claim this shift.')
      setNotice('Shift claimed. The schedule has been refreshed.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not claim this shift.')
    } finally {
      setPendingAction(null)
    }
  }

  async function replayDeadLetter(deadLetterId: string) {
    setPendingAction(`dead-letter:${deadLetterId}`)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(`/api/dead-letters/${deadLetterId}/replay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not replay this job.')
      setNotice(result.duplicate ? 'This replay was already queued.' : 'A new agent run was queued using one workspace credit.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not replay this job.')
    } finally {
      setPendingAction(null)
    }
  }

  async function respondToOffer(runId: string, offerId: string, responseType: 'accept' | 'decline') {
    setPendingAction(offerId)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(`/api/agent-runs/${runId}/respond`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId, offerId, response: responseType }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not update this offer.')
      setNotice(result.status === 'pending_approval' ? 'Accepted. A manager must approve the assignment.' : responseType === 'accept' ? 'Offer accepted.' : 'Offer declined.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update this offer.')
    } finally {
      setPendingAction(null)
    }
  }

  async function saveSpendCap(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPendingAction('spend-cap')
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/subscription', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId, spendCapCents: Math.round(Number(spendCap) * 100) }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not update the spend cap.')
      setNotice('The AI summary spend cap is updated.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the spend cap.')
    } finally {
      setPendingAction(null)
    }
  }

  async function savePolicy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPendingAction('policy')
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/policies', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: workspace.tenantId,
          automationMode,
          maxWeeklyHours: Number(maxWeeklyHours),
          maxConsecutiveDays: Number(maxConsecutiveDays),
          minimumRestHours: Number(minimumRestHours),
          overtimeApprovalHours: Number(overtimeApprovalHours),
          defaultBufferMinutes: Number(defaultBufferMinutes),
          spendApprovalCents: Math.round(Number(spendApproval) * 100),
          requiredCertifications: requiredCertifications.split(',').map((value) => value.trim()).filter(Boolean),
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not update the policy.')
      setNotice('Scheduling guardrails updated.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the policy.')
    } finally {
      setPendingAction(null)
    }
  }

  async function createWebhookCredential() {
    setPendingAction('webhook')
    setCreatedSecret(null)
    setCreatedWebhookUrl(null)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/webhook-credentials', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId, provider: 'pos' }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not create webhook credentials.')
      setCreatedSecret(result.secret)
      setCreatedWebhookUrl(new URL(result.webhookPath, window.location.origin).toString())
      setNotice('Secret created. Copy it now; it will not be shown again.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create webhook credentials.')
    } finally {
      setPendingAction(null)
    }
  }

  async function createSite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPendingAction('site')
    setError(null)
    setNotice(null)
    try {
      const response = await fetch('/api/sites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: workspace.tenantId, name: newSiteName, timezone: newSiteTimezone }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not add this location.')
      setSiteId(result.site.id)
      setNewSiteName('')
      setNotice('Location added. New shifts can be assigned to it.')
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add this location.')
    } finally {
      setPendingAction(null)
    }
  }

  async function copySecret() {
    if (!createdSecret) return
    try {
      await navigator.clipboard.writeText(createdSecret)
      setNotice('Webhook secret copied.')
    } catch {
      setError('Clipboard access is unavailable. Select and copy the secret manually.')
    }
  }

  const initialsLabel = initials(user.name || user.email)

  return (
    <div className="app-layout">
      <aside className="sidebar" aria-label="Workspace navigation">
        <Link className="brand" href="/app">
          <span className="brand-mark"><CalendarDays size={18} aria-hidden="true" /></span>
          <span className="brand-name">shiftsgarden</span>
        </Link>
        <div className="workspace-switcher"><label htmlFor="workspace-select">Workspace</label><select id="workspace-select" value={workspace.tenantId} aria-label="Select workspace" onChange={(event) => router.push(`/app?tenantId=${encodeURIComponent(event.target.value)}`)}>{workspaces.map((item) => <option value={item.tenantId} key={item.tenantId}>{item.name} · {item.workspaceType.replaceAll('_', ' ')}</option>)}</select><Link className="workspace-add" href="/onboarding">Create workspace</Link></div>
        <nav className="sidebar-nav" aria-label="Main">
          <span className="sidebar-label">Workspace</span>
          <a className="sidebar-link active" href="#schedule"><CalendarDays size={17} aria-hidden="true" /> Schedule</a>
          <a className="sidebar-link" href="#agent-runs"><Sparkles size={17} aria-hidden="true" /> Agent runs</a>
          <a className="sidebar-link" href="#team"><Users size={17} aria-hidden="true" /> Team</a>
          {workspace.workspaceType !== 'solo_operator' && <a className="sidebar-link" href="#sites"><Webhook size={17} aria-hidden="true" /> Locations</a>}
          <a className="sidebar-link" href="#controls"><ShieldCheck size={17} aria-hidden="true" /> Policy & spend</a>
        </nav>
        <div className="sidebar-bottom">
          <div className="credit-card">
            <div className="credit-card-top"><span>Agent credits</span><Sparkles size={15} aria-hidden="true" /></div>
            <div className="credit-count">{subscription?.creditsRemaining ?? 0}<small> / 10</small></div>
            <div className="credit-caption">Baseline monthly runs</div>
          </div>
          <div className="user-mini">
            <span className="avatar" aria-hidden="true">{initialsLabel}</span>
            <div><strong>{user.name || 'Workspace member'}</strong><span>{workspace.role}</span></div>
          </div>
          <button className="sidebar-link" type="button" onClick={signOut}><LogOut size={17} aria-hidden="true" /> Sign out</button>
        </div>
      </aside>

      <main className="app-main">
        <header className="app-header">
          <div>
            <Link className="brand mobile-brand" href="/app"><span className="brand-mark"><CalendarDays size={17} aria-hidden="true" /></span><span className="brand-name">shiftsgarden</span></Link>
            <h1>Good work starts with a good week.</h1>
            <p>{workspace.name} · {workspace.timezone} · {workspace.workspaceType.replaceAll('_', ' ')}</p>
          </div>
          <div className="app-header-actions">
            <button className="button button-quiet button-small" type="button" onClick={() => setShowShiftForm((value) => !value)}>
              <Plus size={15} aria-hidden="true" /> Add shift
            </button>
          </div>
        </header>

        {(notice || error) && <p className={error ? 'form-error' : 'notice'} role={error ? 'alert' : 'status'}>{error ?? notice}</p>}

        {showShiftForm && (
          <section className="panel create-shift-panel" aria-labelledby="create-shift-title">
            <div className="panel-header"><div><h2 id="create-shift-title">Add a shift block</h2><p>Times are interpreted in {workspace.timezone}.</p></div><button className="button button-quiet button-small" type="button" onClick={() => setShowShiftForm(false)}>Close</button></div>
            <form className="shift-form" onSubmit={createShift}>
              <div className="field"><label htmlFor="shift-title">Shift title</label><input id="shift-title" value={shiftTitle} onChange={(event) => setShiftTitle(event.target.value)} required maxLength={100} placeholder="Front desk coverage" /></div>
              {sites.length > 0 && <div className="field"><label htmlFor="shift-site">Location</label><select id="shift-site" value={siteId} onChange={(event) => setSiteId(event.target.value)} required>{sites.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}</select></div>}
              <div className="field"><label htmlFor="shift-kind">Work mode</label><select id="shift-kind" value={shiftKind} onChange={(event) => setShiftKind(event.target.value)}><option value="fixed">Fixed shift</option><option value="split">Split shift</option><option value="on_call">On-call window</option><option value="focus_block">Focus block</option><option value="client_buffer">Client buffer</option></select></div>
              <div className="field"><label htmlFor="shift-start">Starts (workspace local time)</label><input id="shift-start" type="datetime-local" value={startsLocal} onChange={(event) => setStartsLocal(event.target.value)} required /></div>
              <div className="field"><label htmlFor="shift-end">Ends (workspace local time)</label><input id="shift-end" type="datetime-local" value={endsLocal} onChange={(event) => setEndsLocal(event.target.value)} required /></div>
              <div className="field"><label htmlFor="shift-capacity">People needed</label><input id="shift-capacity" type="number" min="1" max="50" value={capacity} onChange={(event) => setCapacity(event.target.value)} required /></div>
              <div className="field"><label htmlFor="shift-skills">Required skills</label><input id="shift-skills" value={skills} onChange={(event) => setSkills(event.target.value)} placeholder="e.g. closing, first aid" /><span className="field-help">Separate multiple skills with commas.</span></div>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="button button-primary" type="submit" disabled={pendingAction === 'shift'}>{pendingAction === 'shift' ? 'Saving…' : 'Create shift'} <ArrowRight size={15} aria-hidden="true" /></button>
            </form>
          </section>
        )}

        <section className="overview-grid" aria-label="Workspace overview">
          <article className="metric-card"><div className="metric-label">Scheduled this week <CalendarDays size={15} aria-hidden="true" /></div><div className="metric-value">{slots.length}</div><div className="metric-note">Shift and focus blocks</div></article>
          <article className="metric-card"><div className="metric-label">Open coverage <Clock3 size={15} aria-hidden="true" /></div><div className="metric-value">{openCount}</div><div className="metric-note">Slots still needing people</div></article>
          <article className="metric-card" id="team"><div className="metric-label">Active team <Users size={15} aria-hidden="true" /></div><div className="metric-value">{members.length}</div><div className="metric-note">Workspace members</div></article>
          <article className="metric-card"><div className="metric-label">Agent runs <Activity size={15} aria-hidden="true" /></div><div className="metric-value">{runs.length}</div><div className="metric-note">Recent event activity</div></article>
        </section>

        <div className="content-grid">
          <section className="panel" id="schedule" aria-labelledby="schedule-title">
            <div className="panel-header"><div><h2 id="schedule-title">This week</h2><p>{new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: workspace.timezone }).format(new Date(week.start))} · {workspace.timezone}</p></div><button className="button button-quiet button-small" type="button" onClick={() => setShowShiftForm(true)}><CalendarPlus size={15} aria-hidden="true" /> Add block</button></div>
            {slots.length === 0 ? (
              <div className="empty-panel"><div className="empty-panel-inner"><span className="empty-icon"><CalendarDays size={19} aria-hidden="true" /></span><h3>Your first week is open</h3><p>Add a shift, focus block, or client buffer to give your schedule a starting point.</p><button className="button button-primary button-small" type="button" onClick={() => setShowShiftForm(true)}>Add the first block <ArrowRight size={14} aria-hidden="true" /></button></div></div>
            ) : (
              <div className="schedule-scroll">
                <div className="schedule-grid" role="grid" aria-label="Weekly schedule">
                  <div className="schedule-cell schedule-head" role="columnheader">Time</div>
                  {dayColumns.map((day) => <div className="schedule-cell schedule-head" role="columnheader" key={day.key}><strong>{day.weekday}</strong>{day.day}</div>)}
                  {HOURS.map((hour) => (
                    <div className="schedule-row" role="row" key={hour}>
                      <div className="schedule-cell schedule-time" role="rowheader">{new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, 0, 1, hour)))}</div>
                      {dayColumns.map((day) => {
                        const cellSlots = inGrid.filter((slot) => localDayKey(slot.startsAt, workspace.timezone) === day.key && hourInZone(slot.startsAt, workspace.timezone) === hour)
                        return <div className="schedule-cell" role="gridcell" key={`${day.key}-${hour}`}>
                          {cellSlots.map((slot) => (
                            <div className={`shift-block ${slot.kind === 'focus_block' || slot.kind === 'client_buffer' ? 'focus' : ''} ${slot.kind === 'on_call' ? 'on-call' : ''}`} key={slot.id} aria-label={`${slot.title}, ${timeLabel(slot.startsAt, workspace.timezone)} to ${timeLabel(slot.endsAt, workspace.timezone)}, ${slot.filledCount} of ${slot.capacity} assigned`}>
                              <strong>{slot.title}</strong><small>{timeLabel(slot.startsAt, workspace.timezone)}–{timeLabel(slot.endsAt, workspace.timezone)}</small>
                              {slot.siteName && <small>{slot.siteName}</small>}
                              {slot.assignments.length > 0 && <small>{slot.assignments.map((assignment) => memberNames.get(assignment.memberId) ?? 'Assigned').join(', ')}</small>}
                              {slot.filledCount < slot.capacity && !slot.assignments.some((assignment) => assignment.memberId === workspace.membershipId) && <button className="shift-claim-button" type="button" onClick={() => claimShift(slot.id)} disabled={pendingAction !== null} aria-label={`Claim ${slot.title}`}>{pendingAction === `claim:${slot.id}` ? 'Claiming…' : 'Claim open shift'}</button>}
                            </div>
                          ))}
                        </div>
                      })}
                    </div>
                  ))}
                </div>
                {outsideGrid.length > 0 && <div className="outside-grid"><strong>Outside the daytime grid</strong><div className="outside-grid-list">{outsideGrid.map((slot) => <span className="status-chip" key={slot.id}>{slot.title} · {timeLabel(slot.startsAt, workspace.timezone)}</span>)}</div></div>}
              </div>
            )}
          </section>

          <section className="panel" id="agent-runs" aria-labelledby="runs-title">
            <div className="panel-header"><div><h2 id="runs-title">Agent activity</h2><p>Policy-first recommendations</p></div><Sparkles size={17} aria-hidden="true" /></div>
            <div className="panel-body">
              {runs.length === 0 ? (
                <div className="empty-panel empty-panel-compact"><div className="empty-panel-inner"><span className="empty-icon"><Sparkles size={18} aria-hidden="true" /></span><h3>No runs yet</h3><p>Start a run when coverage changes. Every suggestion is checked against workspace rules.</p></div></div>
              ) : (
                <div className="run-list">
                  {runs.slice(0, 5).map((run) => {
                    const summaryEntry = [...run.decisionLog].reverse().find((entry) => typeof entry.summary === 'string')
                    const summary = summaryEntry?.summary
                    return <article className="run-card" key={run.id}>
                      <div className="run-card-top"><span className="run-icon"><Sparkles size={15} aria-hidden="true" /></span><div className="run-card-heading"><strong>{displayEvent(run.triggerEvent)}</strong><span>{relativeTime(run.createdAt)}</span></div><span className={`status-chip ${run.state}`}>{run.state.replaceAll('_', ' ')}</span></div>
                      {typeof summary === 'string' && <p className="run-summary">{summary}</p>}
                      {run.offers.length > 0 && <div className="offer-list">{run.offers.slice(0, 3).map((offer) => {
                        const reasons = Array.isArray(offer.rationale.reasons) ? offer.rationale.reasons.filter((reason): reason is string => typeof reason === 'string') : []
                        return <div className="offer-row" key={offer.id}>
                          <div className="offer-rank">{offer.rank}</div>
                          <div className="offer-details"><strong>{offer.memberName || 'Team member'}</strong><span>{reasons.slice(0, 2).join(' · ') || 'Passed hard policy checks'}</span></div>
                          {manager && ['pending_approval', 'awaiting_confirmation'].includes(run.state) && ['offered', 'accepted'].includes(offer.status) && <button className="button button-soft button-small" type="button" onClick={() => approveOffer(run.id, offer.id)} disabled={pendingAction === offer.id}>{pendingAction === offer.id ? 'Saving…' : 'Approve'}</button>}
                          {offer.membershipId === workspace.membershipId && offer.status === 'offered' && <div className="offer-actions"><button className="button button-quiet button-small" type="button" onClick={() => respondToOffer(run.id, offer.id, 'decline')} disabled={pendingAction === offer.id}>Decline</button><button className="button button-primary button-small" type="button" onClick={() => respondToOffer(run.id, offer.id, 'accept')} disabled={pendingAction === offer.id}>Accept</button></div>}
                        </div>
                      })}</div>}
                    </article>
                  })}
                </div>
              )}
              <div className="agent-panel">
                <p className="sidebar-label">Hire an agent</p>
                <div className="trigger-row">{TRIGGERS.map((trigger) => <button className="trigger-button" key={trigger.event} type="button" disabled={!manager || pendingAction !== null} onClick={() => triggerAgent(trigger.event)}>{pendingAction === trigger.event ? 'Queueing…' : trigger.label}</button>)}</div>
                <div className="notice">Automated runs rank by fairness and eligibility. Hard constraints always win; offers that cross approval thresholds wait for a manager.</div>
              </div>
            </div>
          </section>
        </div>

        <div className="content-grid bottom-grid">
          <section className="panel" id="controls" aria-labelledby="controls-title">
            <div className="panel-header"><div><h2 id="controls-title">Policy & spend controls</h2><p>Safe defaults; no AI spend unless you enable a cap.</p></div><ShieldCheck size={17} aria-hidden="true" /></div>
            <div className="panel-body">
              <div className="policy-note"><ShieldCheck size={17} aria-hidden="true" /><span>Rest time, weekly hours, certifications, and shift capacity are checked before every assignment.</span></div>
              <form className="policy-form" onSubmit={savePolicy}>
                <div className="policy-form-grid">
                  <div className="field"><label htmlFor="automation-mode">Automation mode</label><select id="automation-mode" value={automationMode} onChange={(event) => setAutomationMode(event.target.value)} disabled={!canManagePolicy}><option value="suggest_only">Suggest only</option><option value="approval_required">Approval required</option><option value="guardrailed_auto">Guardrailed auto</option></select></div>
                  <div className="field"><label htmlFor="max-weekly-hours">Hard weekly hours</label><input id="max-weekly-hours" type="number" min="1" max="80" step="0.5" value={maxWeeklyHours} onChange={(event) => setMaxWeeklyHours(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="max-days">Max consecutive days</label><input id="max-days" type="number" min="1" max="14" value={maxConsecutiveDays} onChange={(event) => setMaxConsecutiveDays(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="minimum-rest">Minimum rest hours</label><input id="minimum-rest" type="number" min="0" max="24" step="0.5" value={minimumRestHours} onChange={(event) => setMinimumRestHours(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="overtime-threshold">Approval after hours</label><input id="overtime-threshold" type="number" min="1" max="80" step="0.5" value={overtimeApprovalHours} onChange={(event) => setOvertimeApprovalHours(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="default-buffer">Rest buffer (minutes)</label><input id="default-buffer" type="number" min="0" max="180" step="5" value={defaultBufferMinutes} onChange={(event) => setDefaultBufferMinutes(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="spend-approval">Spend approval threshold ($)</label><input id="spend-approval" type="number" min="0" max="50000" step="1" value={spendApproval} onChange={(event) => setSpendApproval(Number(event.target.value))} disabled={!canManagePolicy} /></div>
                  <div className="field"><label htmlFor="required-certifications">Required certifications</label><input id="required-certifications" value={requiredCertifications} onChange={(event) => setRequiredCertifications(event.target.value)} placeholder="e.g. first aid, food safety" disabled={!canManagePolicy} /></div>
                </div>
                {canManagePolicy && <button className="button button-quiet button-small" type="submit" disabled={pendingAction === 'policy'}>{pendingAction === 'policy' ? 'Saving…' : 'Save guardrails'} <ArrowRight size={14} aria-hidden="true" /></button>}
              </form>
              <form className="spend-form" onSubmit={saveSpendCap}>
                <label htmlFor="spend-cap">AI summary spend cap <small>Optional; set to $0 to keep agent summaries deterministic.</small></label>
                <div className="spend-controls"><span>$</span><input id="spend-cap" type="number" min="0" max="500" step="0.01" value={spendCap} onChange={(event) => setSpendCap(Number(event.target.value))} /><button className="button button-primary button-small" type="submit" disabled={!manager || pendingAction === 'spend-cap'}>{pendingAction === 'spend-cap' ? 'Saving…' : 'Save cap'}</button></div>
                <small className="field-help">Reserved this period: ${((subscription?.spendUsedCents ?? 0) / 100).toFixed(2)} of ${((subscription?.spendCapCents ?? 0) / 100).toFixed(2)}. Each optional AI summary reserves up to $0.01.</small>
              </form>
            </div>
          </section>

          <section className="panel" aria-labelledby="webhook-title">
            <div className="panel-header"><div><h2 id="webhook-title">Event connection</h2><p>Signed POS and coverage triggers</p></div><Webhook size={17} aria-hidden="true" /></div>
            <div className="panel-body">
              <p className="webhook-copy">Create a one-time secret for a POS or event source. Sign the timestamp and exact request body with HMAC-SHA256.</p>
              {manager && <button className="button button-quiet button-small" type="button" onClick={createWebhookCredential} disabled={pendingAction !== null}>{pendingAction === 'webhook' ? 'Creating…' : 'Generate POS webhook secret'} <ArrowRight size={14} aria-hidden="true" /></button>}
              {createdSecret && <div className="secret-reveal" role="status"><strong>Copy this secret now</strong><code>{createdSecret}</code><button className="button button-soft button-small" type="button" onClick={copySecret}><Check size={14} aria-hidden="true" /> Copy secret</button>{createdWebhookUrl && <><strong>POST endpoint</strong><code>{createdWebhookUrl}</code><small>Send x-shiftsgarden-timestamp (Unix seconds) and x-shiftsgarden-signature: hex HMAC-SHA256(secret, timestamp + &quot;.&quot; + exact raw request body).</small></>}<small>It is encrypted at rest and will not be shown again after you leave this page.</small></div>}
              {subscription && <p className="field-help webhook-caution">Webhook events require a valid signature and use one agent run credit.</p>}
            </div>
          </section>

          {workspace.workspaceType !== 'solo_operator' && <section className="panel" id="sites" aria-labelledby="sites-title">
            <div className="panel-header"><div><h2 id="sites-title">Locations</h2><p>Keep coverage tied to the right site.</p></div><Users size={17} aria-hidden="true" /></div>
            <div className="panel-body">
              <ul className="site-list">{sites.map((site) => <li key={site.id}><strong>{site.name}</strong><span>{site.timezone}</span></li>)}</ul>
              {canManageSites && <form className="site-form" onSubmit={createSite}>
                <div className="field"><label htmlFor="new-site-name">Add a location</label><input id="new-site-name" value={newSiteName} onChange={(event) => setNewSiteName(event.target.value)} required maxLength={80} placeholder="Downtown" /></div>
                <div className="field"><label htmlFor="new-site-timezone">Location time zone</label><input id="new-site-timezone" value={newSiteTimezone} onChange={(event) => setNewSiteTimezone(event.target.value)} required maxLength={80} /></div>
                <button className="button button-primary button-small" type="submit" disabled={pendingAction === 'site'}>{pendingAction === 'site' ? 'Adding…' : 'Add location'}</button>
              </form>}
            </div>
          </section>}

          {metrics && <section className="panel operations-panel" aria-labelledby="operations-title">
            <div className="panel-header"><div><h2 id="operations-title">Operations & audit</h2><p>Queue health and immutable workspace activity</p></div><Activity size={17} aria-hidden="true" /></div>
            <div className="panel-body">
              <div className="operations-grid" aria-label="Seven-day operations metrics">
                <div className="operations-metric"><span>Ready queue</span><strong>{metrics.pendingJobs}</strong><small>{metrics.oldestQueueAgeSeconds ? `Oldest ${metrics.oldestQueueAgeSeconds}s` : 'No waiting jobs'}</small></div>
                <div className="operations-metric"><span>Dead letters</span><strong>{metrics.deadLetterDepth}</strong><small>Awaiting operator review</small></div>
                <div className="operations-metric"><span>Blocked conflicts</span><strong>{metrics.blockedAssignmentConflicts}</strong><small>Last seven days</small></div>
                <div className="operations-metric"><span>First offer</span><strong>{metrics.measuredRuns ? `${(metrics.averageFirstOfferMs / 1000).toFixed(1)}s` : '—'}</strong><small>{metrics.measuredRuns ? `${metrics.measuredRuns} runs with offers` : 'No offers measured yet'}</small></div>
              </div>
              <div className="operations-lists">
                <section aria-labelledby="dead-letters-title"><h3 id="dead-letters-title">Dead-letter queue</h3>{deadLetters.length ? <ul className="operations-list">{deadLetters.map((item) => <li key={item.id}><div><strong>{displayEvent(item.jobType)}</strong><small>{item.attempts} attempts · {relativeTime(item.failedAt)}</small></div><button className="button button-quiet button-small" type="button" onClick={() => replayDeadLetter(item.id)} disabled={pendingAction !== null}>{pendingAction === `dead-letter:${item.id}` ? 'Queueing…' : 'Replay · 1 credit'}</button></li>)}</ul> : <p className="operations-empty">No jobs need replay.</p>}</section>
                <section aria-labelledby="audit-title"><h3 id="audit-title">Recent audit events</h3>{auditLogs.length ? <ul className="operations-list">{auditLogs.map((item) => <li key={item.id}><div><strong>{displayEvent(item.action)}</strong><small>{item.actorType} · {displayEvent(item.resourceType)} · {relativeTime(item.createdAt)}</small></div></li>)}</ul> : <p className="operations-empty">No activity recorded yet.</p>}</section>
              </div>
            </div>
          </section>}
        </div>
      </main>

      <nav className="mobile-nav" aria-label="Quick navigation">
        <a className="active" href="#schedule"><CalendarDays size={18} aria-hidden="true" />Schedule</a>
        <a href="#agent-runs"><Sparkles size={18} aria-hidden="true" />Agents</a>
        <a href="#team"><Users size={18} aria-hidden="true" />Team</a>
        {workspace.workspaceType !== 'solo_operator' && <a href="#sites"><Webhook size={18} aria-hidden="true" />Sites</a>}
        <a href="#controls"><ShieldCheck size={18} aria-hidden="true" />Controls</a>
      </nav>
    </div>
  )
}
