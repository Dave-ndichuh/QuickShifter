import Link from 'next/link'
import { redirect } from 'next/navigation'
import { CalendarDays } from 'lucide-react'
import { WorkspaceSetupForm } from '@/components/workspace-setup-form'
import { getSessionUser } from '@/server/identity'

export const dynamic = 'force-dynamic'

export default async function OnboardingPage() {
  const user = await getSessionUser()
  if (!user) redirect('/sign-in')

  return (
    <main className="onboarding-shell">
      <Link className="brand" href="/" aria-label="ShiftsGarden home">
        <span className="brand-mark"><CalendarDays size={18} aria-hidden="true" /></span>
        <span className="brand-name">shiftsgarden</span>
      </Link>
      <section className="onboarding-card">
        <span className="eyebrow"><span className="eyebrow-dot" /> A workspace that fits</span>
        <h1>Start with your kind of work.</h1>
        <p>We’ll set up a private workspace with sensible scheduling guardrails. Add a schedule first, then tune the policies to match how you work.</p>
        <WorkspaceSetupForm />
      </section>
    </main>
  )
}
