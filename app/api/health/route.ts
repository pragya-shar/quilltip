import { NextResponse } from 'next/server'

import {
  buildHealthReport,
  checkBackend,
  checkChainHealth,
} from '@/lib/health/buildHealthReport'
import { STELLAR_CONFIG } from '@/lib/stellar/config'

export const dynamic = 'force-dynamic'

/**
 * Uptime check. Reports the build commit, deployment environment, Stellar
 * network, whether the Convex backend answers, whether tab tips can be
 * offered (`tabReady`), and whether the backend still looks for work
 * (`jobsLook`). Returns 503 when the backend is unreachable or not
 * configured. Neither readiness, a review nor the look changes the HTTP
 * status.
 */
export async function GET() {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL
  const backend = await checkBackend(convexUrl)
  const report = buildHealthReport({
    env: process.env,
    network: STELLAR_CONFIG.NETWORK,
    backend,
    convexUrl,
    ...(backend === 'ok' ? await checkChainHealth(convexUrl) : {}),
  })
  return NextResponse.json(report, {
    status: report.status === 'ok' ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  })
}
