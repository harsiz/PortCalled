// pulls port progress from the fan trackers on a cron (every 3h) and merges them by weight.
// visitors never trigger a fetch except the very first one when theres no data at all
import type { Context } from 'hono'
import type { App, Env } from './types'
import { html, page, ago } from './views'

export type Build = { id: string; name: string; score: number; fps: number; stage: string; approach: string }
export type Board = {
  updated: string
  fetchedAt: number
  exe: { status: string; note: string }
  builds: Build[]
  history: { date: string; leader: number }[]
  headlines: { title: string; outlet: string; link: string; date: string }[]
  sources: { name: string; url: string; weight: number }[]
}
type Parsed = Omit<Board, 'fetchedAt' | 'sources'>

// add more trackers here. weight decides how much each one counts when they disagree on a build
export const sources: {
  name: string
  url: string
  home: string
  weight: number
  parse: (j: any) => Parsed
}[] = [
  {
    name: 'PortWatch VI',
    url: 'https://portwatch-vi.xyz/data/tracker.json',
    home: 'https://portwatch-vi.xyz/',
    weight: 1,
    parse: parsePortwatch,
  },
]

const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const clamp01 = (v: unknown) => Math.min(1, Math.max(0, num(v)))

const stages: [string, string][] = [
  ['playable', 'Playable'],
  ['world', 'In world'],
  ['menu', 'Menu'],
  ['boots', 'Boots'],
  ['loads', 'Loads'],
]

// our own 0-100 score from their per build checklist. fps caps at 30
export function scoreOf(g: any) {
  if (!g || typeof g !== 'object') return 0
  const s =
    clamp01(g.loads) * 5 +
    clamp01(g.boots) * 5 +
    clamp01(g.menu) * 10 +
    clamp01(g.world) * 10 +
    clamp01(g.playable) * 15 +
    clamp01(g.story) * 15 +
    clamp01(g.render) * 15 +
    (Math.min(30, Math.max(0, num(g.fps))) / 30) * 15 +
    clamp01(g.stability) * 10
  return Math.round(s * 10) / 10
}

export function parsePortwatch(j: any): Parsed {
  const builds: Build[] = (Array.isArray(j?.efforts) ? j.efforts : [])
    .filter((e: any) => e && e.tier === 'tracked' && typeof e.id === 'string')
    .map((e: any) => ({
      id: str(e.id, 60),
      name: str(e.name, 60) || str(e.id, 60),
      score: scoreOf(e.gta),
      fps: num(e.gta?.fps),
      stage: stages.find(([k]) => num(e.gta?.[k]) >= 1)?.[1] || 'Groundwork',
      approach: str(e.approach, 60),
    }))
  return {
    updated: str(j?.updated, 40),
    exe: { status: str(j?.exe?.status, 30), note: str(j?.exe?.note, 600) },
    builds,
    history: (Array.isArray(j?.history) ? j.history : [])
      .slice(-30)
      .map((h: any) => ({ date: str(h?.date, 10), leader: Math.min(100, Math.max(0, num(h?.leader))) })),
    headlines: (Array.isArray(j?.headlines) ? j.headlines : [])
      // only google news links. keeps us from ever pointing at a repo or a download by accident
      .filter((h: any) => str(h?.link, 2000).startsWith('https://news.google.com/'))
      .slice(0, 8)
      .map((h: any) => ({
        title: str(h.title, 200),
        outlet: str(h.outlet, 60),
        link: str(h.link, 2000),
        date: str(h.date, 30),
      })),
  }
}

// weighted average of each builds score across whatever sources have it. everything else comes from the heaviest source
export function merge(
  parts: { weight: number; name: string; url: string; data: Parsed }[],
): Omit<Board, 'fetchedAt'> | null {
  if (!parts.length) return null
  const sorted = parts.slice().sort((a, b) => b.weight - a.weight)
  const acc = new Map<string, { b: Build; w: number; s: number }>()
  for (const p of sorted)
    for (const b of p.data.builds) {
      const cur = acc.get(b.id)
      if (cur) {
        cur.w += p.weight
        cur.s += b.score * p.weight
      } else acc.set(b.id, { b: { ...b }, w: p.weight, s: b.score * p.weight })
    }
  const builds = [...acc.values()]
    .map((x) => ({ ...x.b, score: Math.round((x.s / x.w) * 10) / 10 }))
    .sort((a, b) => b.score - a.score)
  const top = sorted[0].data
  return { ...top, builds, sources: sorted.map((p) => ({ name: p.name, url: p.url, weight: p.weight })) }
}

export async function refreshTracker(env: Env) {
  const db = env.DB
  const t = Date.now()
  await db
    .prepare(
      "INSERT INTO tracker (id, triedAt) VALUES ('board', ?) ON CONFLICT (id) DO UPDATE SET triedAt = ?",
    )
    .bind(t, t)
    .run()
  const parts: { weight: number; name: string; url: string; data: Parsed }[] = []
  for (const s of sources) {
    try {
      const res = await fetch(s.url, {
        headers: { 'user-agent': 'portcalled (+https://port-called.xyz)' },
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) throw new Error(`${s.name} returned ${res.status}`)
      const data = s.parse(await res.json())
      await db
        .prepare(
          'INSERT INTO tracker (id, data, fetchedAt) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data, fetchedAt = excluded.fetchedAt',
        )
        .bind(s.name, JSON.stringify(data), t)
        .run()
      parts.push({ weight: s.weight, name: s.name, url: s.home, data })
    } catch (e) {
      // keep the last good copy of this source
      console.error('tracker fetch failed', s.name, String(e))
      const old = await db
        .prepare('SELECT data FROM tracker WHERE id = ?')
        .bind(s.name)
        .first<{ data: string }>()
      if (old?.data) parts.push({ weight: s.weight, name: s.name, url: s.home, data: JSON.parse(old.data) })
    }
  }
  const board = merge(parts)
  if (!board) return null
  await db
    .prepare("UPDATE tracker SET data = ?, fetchedAt = ? WHERE id = 'board'")
    .bind(JSON.stringify({ ...board, fetchedAt: t }), t)
    .run()
  return board
}

export async function getBoard(c: Context<App>): Promise<Board | null> {
  const row = await c.env.DB.prepare("SELECT data, triedAt FROM tracker WHERE id = 'board'").first<{
    data: string | null
    triedAt: number
  }>()
  if (row?.data) return JSON.parse(row.data)
  // nothing yet (fresh deploy). one try per 10 min tops, in the background
  if (!row || Date.now() - row.triedAt > 600000) c.executionCtx.waitUntil(refreshTracker(c.env))
  return null
}

function bar(score: number) {
  return html`<svg class="pc-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect width="100" height="6" rx="3" class="pc-bar-bg" />
    <rect width="${Math.max(2, Math.min(100, score))}" height="6" rx="3" class="pc-bar-fg" />
  </svg>`
}

function buildRow(b: Build, i: number) {
  return html`<div class="py-2 pc-build">
    <div class="d-flex justify-content-between align-items-baseline gap-2">
      <span class="fw-semibold">${i + 1}. ${b.name}</span><span class="small fw-semibold">${b.score}</span>
    </div>
    ${bar(b.score)}
    <div class="small pc-muted">
      ${b.stage}${b.fps ? html` &middot; ${b.fps} fps` : ''}${b.approach ? html` &middot; ${b.approach}` : ''}
    </div>
  </div>`
}

function credit(board: Board) {
  return html`<div class="small pc-muted mt-2">
    From
    ${board.sources.map((s, i) => html`${i ? ', ' : ''}<a href="${s.url}" target="_blank" rel="noopener noreferrer nofollow">${s.name}</a>`)}
    &middot; checked ${ago(board.fetchedAt)}
  </div>`
}

export function boardCard(board: Board | null) {
  if (!board)
    return html`<div class="pc-card p-3">
      <h2 class="h6">Port board</h2>
      <p class="small pc-muted mb-0">Loading tracker data, check back in a minute.</p>
    </div>`
  return html`<div class="pc-card p-3">
    <div class="d-flex justify-content-between align-items-center mb-1">
      <h2 class="h6 mb-0">Port board</h2>
      ${board.exe.status ? html`<span class="pc-chip">exe ${board.exe.status}</span>` : ''}
    </div>
    ${board.builds.slice(0, 5).map(buildRow)}
    <a class="btn btn-text btn-sm px-0" href="/tracker">Full board</a>
    ${credit(board)}
  </div>`
}

function spark(h: { date: string; leader: number }[]) {
  if (h.length < 2) return ''
  const W = 600
  const H = 120
  const d = h
    .map(
      (p, i) =>
        `${i ? 'L' : 'M'}${((i / (h.length - 1)) * W).toFixed(1)},${(H - (p.leader / 100) * H).toFixed(1)}`,
    )
    .join('')
  return html`<svg
      class="pc-spark"
      viewBox="0 0 ${W} ${H}"
      preserveAspectRatio="none"
      role="img"
      aria-label="Leader score by day"
    >
      <path d="${d}" class="pc-line pc-s0" fill="none" stroke-width="2" vector-effect="non-scaling-stroke" />
    </svg>
    <div class="d-flex justify-content-between small pc-muted">
      <span>${h[0].date}</span><span>${h[h.length - 1].date}</span>
    </div>`
}

export async function trackerPage(c: Context<App>) {
  const board = await getBoard(c)
  if (!board) return c.html(page(c, 'Port board', boardCard(null)))
  const body = html` <h1 class="h4 mb-1">Port board</h1>
    <p class="pc-muted">
      How far the unofficial PC builds have gotten, scored 0 to 100 from public tracker data. We only show
      names and progress here, no downloads or repo links.
    </p>
    <div class="row g-4">
      <div class="col-lg-7">
        <div class="pc-card p-3">${board.builds.slice(0, 30).map(buildRow)} ${credit(board)}</div>
      </div>
      <div class="col-lg-5">
        ${
          board.exe.status
            ? html`<div class="pc-card p-3 mb-3">
                <h2 class="h6">Executable: ${board.exe.status}</h2>
                <p class="small mb-0">${board.exe.note}</p>
              </div>`
            : ''
        }
        ${
          board.history.length > 1
            ? html`<div class="pc-card p-3 mb-3">
                <h2 class="h6">Top build by day (their score)</h2>
                ${spark(board.history)}
              </div>`
            : ''
        }
        ${
          board.headlines.length
            ? html`<div class="pc-card p-3">
                <h2 class="h6">Headlines</h2>
                ${board.headlines.map(
                  (h) =>
                    html`<div class="py-1">
                      <a href="${h.link}" target="_blank" rel="noopener noreferrer nofollow">${h.title}</a>
                      <span class="small pc-muted">${h.outlet}</span>
                    </div>`,
                )}
              </div>`
            : ''
        }
      </div>
    </div>`
  return c.html(
    page(c, 'Port board', body, {
      desc: 'Progress of the unofficial GTA VI PC builds, merged from fan trackers.',
    }),
  )
}
