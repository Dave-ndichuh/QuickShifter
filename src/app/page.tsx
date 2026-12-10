import Link from 'next/link'
import { ArrowRight, CalendarDays, CircleCheck, ShieldCheck, Sparkles } from 'lucide-react'

function Brand() {
  return (
    <Link className="brand" href="/" aria-label="ShiftsGarden home">
      <span className="brand-mark"><CalendarDays aria-hidden="true" size={18} /></span>
      <span className="brand-name">shiftsgarden</span>
    </Link>
  )
}

export default function HomePage() {
  return (
    <main className="landing">
      <header className="site-header">
        <Brand />
        <nav className="nav-links" aria-label="Main navigation">
          <a href="#how-it-works">How it works</a>
          <a href="#guardrails">Guardrails</a>
          <Link href="/sign-in">Sign in</Link>
          <Link className="button button-primary button-small" href="/sign-up">Create workspace <ArrowRight size={15} aria-hidden="true" /></Link>
        </nav>
      </header>

      <section className="hero">
        <div>
          <span className="eyebrow"><span className="eyebrow-dot" /> Scheduling that adapts</span>
          <h1>Make room for <span>good work.</span></h1>
          <p className="hero-copy">ShiftsGarden helps teams fill coverage gaps fairly, keep hours in check, and give people a schedule that fits the way they work.</p>
          <div className="hero-actions">
            <Link className="button button-primary" href="/sign-up">Start a workspace <ArrowRight size={17} aria-hidden="true" /></Link>
            <a className="button button-quiet" href="#how-it-works">See how it works</a>
          </div>
          <p className="hero-note">For multi-site teams, growing businesses, and solo operators.</p>
        </div>

        <div className="hero-demo" aria-label="Illustration of a weekly shift schedule">
          <div className="demo-top">
            <div><div className="demo-title">Coverage this week</div><div className="demo-caption">A calmer view of what needs attention</div></div>
            <span className="demo-pill">Policy checked</span>
          </div>
          <div className="demo-grid" aria-hidden="true">
            <div />
            <div className="demo-day">MON</div><div className="demo-day">TUE</div><div className="demo-day">WED</div>
            <div className="demo-time">8:00 AM</div>
            <div className="demo-slot"><strong>Front desk</strong>8:00–12:00</div><div className="demo-slot empty" /><div className="demo-slot focus"><strong>Focus block</strong>Protected</div>
            <div className="demo-time">12:00 PM</div>
            <div className="demo-slot empty" /><div className="demo-slot"><strong>Floor lead</strong>12:00–4:00</div><div className="demo-slot"><strong>Client work</strong>12:30–3:30</div>
            <div className="demo-time">4:00 PM</div>
            <div className="demo-slot"><strong>Closing</strong>4:00–7:00</div><div className="demo-slot empty" /><div className="demo-slot empty" />
          </div>
          <div className="demo-foot"><span className="demo-status">No rest conflicts</span><span>Fairness stays visible</span></div>
        </div>
      </section>

      <section className="section" id="how-it-works">
        <div className="section-heading">
          <div><span className="eyebrow">Built for the real week</span><h2>Coverage without the guesswork.</h2></div>
          <p>One flexible workspace brings scheduling, human approval, and event-based assistance together—without asking every team to work the same way.</p>
        </div>
        <div className="feature-grid">
          <article className="feature" id="guardrails">
            <span className="feature-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
            <h3>Guardrails before offers</h3>
            <p>Rest time, skills, weekly hours, and overtime are checked before a person is suggested or assigned.</p>
          </article>
          <article className="feature">
            <span className="feature-icon"><Sparkles size={20} aria-hidden="true" /></span>
            <h3>Help when plans change</h3>
            <p>Coverage gaps and other triggers start a traceable run, with clear recommendations and a human override.</p>
          </article>
          <article className="feature">
            <span className="feature-icon"><CircleCheck size={20} aria-hidden="true" /></span>
            <h3>Fairness you can explain</h3>
            <p>Candidate ranking shows the workload and policy reasons behind each suggestion—not a black box score.</p>
          </article>
        </div>
      </section>

      <footer className="site-footer"><Brand /><span>Flexible schedules. Clear boundaries. Better coverage.</span></footer>
    </main>
  )
}
