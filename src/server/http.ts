import { NextResponse } from 'next/server'

export function apiError(error: unknown) {
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  if (code === 'NOT_FOUND') return NextResponse.json({ error: error instanceof Error ? error.message : 'Not found.' }, { status: 404 })
  if (code === 'FORBIDDEN') return NextResponse.json({ error: 'You do not have access to this workspace.' }, { status: 403 })
  if (code === 'CONFLICT') return NextResponse.json({ error: error instanceof Error ? error.message : 'This change conflicts with a recent schedule update.' }, { status: 409 })
  if (code === 'POLICY_BLOCKED') return NextResponse.json({ error: error instanceof Error ? error.message : 'This request is blocked by the scheduling policy.' }, { status: 422 })
  if (code === 'CREDITS_EXHAUSTED') return NextResponse.json({ error: error instanceof Error ? error.message : 'No agent run credits remain.' }, { status: 402 })
  if (error instanceof Error && error.message === 'UNAUTHORIZED') {
    return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 })
  }
  if (error instanceof Error && error.message === 'FORBIDDEN') {
    return NextResponse.json({ error: 'You do not have access to this workspace.' }, { status: 403 })
  }
  if (error instanceof Error && error.message === 'NOT_FOUND') {
    return NextResponse.json({ error: 'The requested item was not found.' }, { status: 404 })
  }
  if (error instanceof Error && error.message === 'CONFLICT') {
    return NextResponse.json({ error: 'This change conflicts with a recent schedule update.' }, { status: 409 })
  }
  if (error instanceof Error && error.message === 'POLICY_BLOCKED') {
    return NextResponse.json({ error: error.cause instanceof Error ? error.cause.message : 'This request is blocked by the workspace scheduling policy.' }, { status: 422 })
  }
  console.error(JSON.stringify({ event: 'api.request_failed', message: error instanceof Error ? error.message : 'unknown error' }))
  return NextResponse.json({ error: 'The request could not be completed.' }, { status: 500 })
}
