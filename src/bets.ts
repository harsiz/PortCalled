// bets: list, detail page, buying, cashing out, resolving. trading math lives in amm.ts
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { App } from './types'
import { page, html, errorPage, csrfField, fmt, ago, avatar, type Html } from './views'
import { sharesFor, sellValue, prices, pct } from './amm'
import { int, limited, day } from './util'
import { commentList } from './comments'

type Ctx = Context<App>

export type Bet = {
  id: number
  title: string
  descr: string
  status: 'open' | 'closed' | 'resolved' | 'cancelled'
  b: number
  closesAt: number
  winner: number | null
  volume: number
  version: number
  createdAt: number
  resolvedAt: number | null
}
export type Outcome = { id: number; label: string; q: number }

export const maxTrade = 10000
export const dailyBonus = 100

// fixed messages only, never echo user input back through the url
const msgs: Record<string, [string, string]> = {
  bought: ['success', 'Bet placed. Good luck.'],
  sold: ['success', 'Cashed out.'],
  moved: ['warning', 'The odds moved while you were betting. Check the new price and try again.'],
  broke: ['danger', "You don't have enough points for that."],
  closed: ['warning', 'This bet is closed.'],
  bad: ['danger', "That didn't look right, try again."],
  slow: ['warning', "You're going a bit fast. Wait a few seconds."],
  banned: ['danger', 'Your account is suspended.'],
  claimed: ['success', `+${dailyBonus} points added. Come back tomorrow for more.`],
  early: ['warning', 'You already claimed your daily points. Try again later.'],
  commented: ['success', 'Comment posted.'],
  captcha: ['danger', 'The captcha check failed, try again.'],
  badchars: ['danger', 'Comments can only use plain text (ASCII) and emojis.'],
  badword: ['danger', 'Your comment has a word we do not allow. Keep it clean.'],
  empty: ['warning', 'Comment is empty or too long (500 characters max).'],
  entered: ['success', "You're in. Winners get picked when the giveaway ends."],
  gclosed: ['warning', 'That giveaway is closed, or you already entered.'],
  young: ['warning', 'Your account needs to be at least a day old to enter giveaways.'],
}

export function flash(c: Ctx) {
  const m = msgs[c.req.query('msg') || '']
  return m ? html`<div class="alert alert-${m[0]} py-2">${m[1]}</div>` : ''
}

export const isOpen = (b: Bet) => b.status === 'open' && b.closesAt > Date.now()

export async function loadBet(db: D1Database, id: number) {
  const [a, o] = await db.batch([
    db.prepare('SELECT * FROM bets WHERE id = ?').bind(id),
    db.prepare('SELECT id, label, q FROM outcomes WHERE betId = ? ORDER BY pos').bind(id),
  ])
  const bet = a.results[0] as Bet | undefined
  return bet ? { bet, outs: o.results as Outcome[] } : null
}

const snap = (p: number[]) => JSON.stringify(p.map((x) => Math.round(x * 10000) / 10000))

export async function createBet(
  db: D1Database,
  d: { title: string; descr: string; closesAt: number; b: number; labels: string[] },
) {
  const t = Date.now()
  const bet = await db
    .prepare('INSERT INTO bets (title, descr, b, closesAt, createdAt) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(d.title, d.descr, d.b, d.closesAt, t)
    .first<{ id: number }>()
  const id = bet!.id
  await db.batch([
    ...d.labels.map((l, i) =>
      db.prepare('INSERT INTO outcomes (betId, label, pos) VALUES (?, ?, ?)').bind(id, l, i),
    ),
    db
      .prepare('INSERT INTO history (betId, at, p) VALUES (?, ?, ?)')
      .bind(id, t, snap(d.labels.map(() => 1 / d.labels.length))),
  ])
  return id
}

// pays 1 point per share (rounded down) to everyone holding the winner
export async function resolveBet(db: D1Database, id: number, outcomeId: number) {
  const t = Date.now()
  const ok = await db.prepare('SELECT 1 FROM outcomes WHERE id = ? AND betId = ?').bind(outcomeId, id).first()
  if (!ok) return false
  try {
    await db.batch([
      // 'x' fails the status CHECK and rolls the batch back, so a bet can never pay out twice
      db
        .prepare(
          `UPDATE bets SET status = CASE WHEN status IN ('open', 'closed') THEN 'resolved' ELSE 'x' END,
           winner = ?, resolvedAt = ? WHERE id = ?`,
        )
        .bind(outcomeId, t, id),
      db
        .prepare(
          `INSERT INTO ledger (userId, delta, reason, createdAt)
           SELECT userId, CAST(shares AS INTEGER), ?, ? FROM positions WHERE outcomeId = ? AND shares >= 1`,
        )
        .bind(`won bet #${id}`, t, outcomeId),
      db
        .prepare(
          `UPDATE users SET points = points + (SELECT CAST(p.shares AS INTEGER) FROM positions p
           WHERE p.userId = users.id AND p.outcomeId = ?1)
           WHERE id IN (SELECT userId FROM positions WHERE outcomeId = ?1 AND shares >= 1)`,
        )
        .bind(outcomeId),
    ])
  } catch (e) {
    if (String(e).includes('CHECK')) return false
    throw e
  }
  return true
}

// refunds whatever people still have in (spent minus what they already cashed out)
export async function cancelBet(db: D1Database, id: number) {
  const t = Date.now()
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE bets SET status = CASE WHEN status IN ('open', 'closed') THEN 'cancelled' ELSE 'x' END,
           resolvedAt = ? WHERE id = ?`,
        )
        .bind(t, id),
      db
        .prepare(
          `INSERT INTO ledger (userId, delta, reason, createdAt)
           SELECT userId, SUM(spent), ?, ? FROM positions WHERE betId = ? GROUP BY userId HAVING SUM(spent) > 0`,
        )
        .bind(`refund, bet #${id} cancelled`, t, id),
      db
        .prepare(
          `UPDATE users SET points = points + (SELECT SUM(p.spent) FROM positions p WHERE p.userId = users.id AND p.betId = ?1)
           WHERE id IN (SELECT userId FROM positions WHERE betId = ?1 AND spent > 0)`,
        )
        .bind(id),
    ])
  } catch (e) {
    if (String(e).includes('CHECK')) return false
    throw e
  }
  return true
}

function countdown(ms: number) {
  const left = Math.max(0, ms - Date.now())
  const d = Math.floor(left / day)
  const h = Math.floor((left % day) / 3600000)
  const m = Math.floor((left % 3600000) / 60000)
  const box = (n: number, l: string) =>
    html`<div class="text-center">
      <div class="pc-cd-n">${String(n).padStart(2, '0')}</div>
      <div class="pc-cd-l">${l}</div>
    </div>`
  return html`<div class="pc-cd d-flex gap-3" data-closes="${ms}">
    ${box(d, 'DAYS')}${box(h, 'HRS')}${box(m, 'MINS')}
  </div>`
}

function statusChip(b: Bet) {
  if (b.status === 'resolved') return html`<span class="pc-chip">Resolved</span>`
  if (b.status === 'cancelled') return html`<span class="pc-chip">Cancelled</span>`
  if (!isOpen(b)) return html`<span class="pc-chip">Closed, waiting on result</span>`
  return html`<span class="pc-chip pc-live">Open</span>`
}

// step chart of every outcome's chance over time. plain svg, numbers only so its safe
function chart(rows: { at: number; p: string }[], outs: Outcome[], b: number, end: number) {
  const W = 800
  const H = 220
  const pts = rows.map((r) => ({ at: r.at, p: JSON.parse(r.p) as number[] }))
  pts.push({
    at: end,
    p: prices(
      outs.map((o) => o.q),
      b,
    ),
  })
  const t0 = pts[0].at
  const span = Math.max(1, end - t0)
  const x = (t: number) => ((t - t0) / span) * W
  const y = (p: number) => H - p * H
  const lines = outs.map((_, i) => {
    let d = ''
    let prev = 0
    pts.forEach((pt, k) => {
      const px = x(pt.at).toFixed(1)
      const py = y(pt.p[i] ?? 0).toFixed(1)
      d += k === 0 ? `M${px},${py}` : `L${px},${prev}L${px},${py}`
      prev = Number(py)
    })
    return html`<path
      d="${d}"
      class="pc-line pc-s${i % 8}"
      fill="none"
      stroke-width="2"
      vector-effect="non-scaling-stroke"
    />`
  })
  const grid = [0.25, 0.5, 0.75].map(
    (g) =>
      html`<line
        x1="0"
        x2="${W}"
        y1="${y(g)}"
        y2="${y(g)}"
        class="pc-grid"
        vector-effect="non-scaling-stroke"
      />`,
  )
  return html`<div class="d-flex gap-2">
    <svg
      class="pc-chart"
      viewBox="0 0 ${W} ${H}"
      preserveAspectRatio="none"
      role="img"
      aria-label="Chance over time"
    >
      ${grid}${lines}
    </svg>
    <div class="pc-yax"><span>100%</span><span>75%</span><span>50%</span><span>25%</span><span>0%</span></div>
  </div>`
}

export function legend(outs: Outcome[], p: number[]) {
  return html`<div class="d-flex flex-wrap gap-3 small">
    ${outs.map((o, i) => html`<span><span class="pc-sw pc-c${i % 8}"></span> ${o.label} ${pct(p[i])}</span>`)}
  </div>`
}

function betCard(bet: Bet, outs: Outcome[]) {
  const p = prices(
    outs.map((o) => o.q),
    bet.b,
  )
  const top = outs
    .map((o, i) => ({ o, p: p[i], i }))
    .sort((a, b2) => b2.p - a.p)
    .slice(0, 3)
  return html`<a class="pc-card pc-card-link p-3 h-100" href="/bets/${bet.id}">
    <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
      <h2 class="h6 mb-0">${bet.title}</h2>
      ${statusChip(bet)}
    </div>
    ${top.map(
      (t) =>
        html`<div class="d-flex justify-content-between small py-1">
          <span><span class="pc-sw pc-c${t.i % 8}"></span> ${t.o.label}</span
          ><span class="fw-semibold">${pct(t.p)}</span>
        </div>`,
    )}
    <div class="small pc-muted mt-2">
      ${fmt(bet.volume)} pts traded &middot;
      ${isOpen(bet) ? 'closes ' + new Date(bet.closesAt).toUTCString().slice(5, 16) : 'closed'}
    </div>
  </a>`
}

export const bets = new Hono<App>()

export async function betList(c: Ctx) {
  const db = c.env.DB
  const [a, o, r] = await db.batch([
    db
      .prepare(
        "SELECT * FROM bets WHERE status IN ('open', 'closed') ORDER BY (closesAt > ?) DESC, volume DESC LIMIT 60",
      )
      .bind(Date.now()),
    db.prepare(
      "SELECT o.betId, o.id, o.label, o.q FROM outcomes o JOIN bets b ON b.id = o.betId WHERE b.status IN ('open', 'closed') ORDER BY o.pos",
    ),
    db.prepare("SELECT * FROM bets WHERE status = 'resolved' ORDER BY resolvedAt DESC LIMIT 6"),
  ])
  const byBet = new Map<number, Outcome[]>()
  for (const x of o.results as (Outcome & { betId: number })[]) {
    if (!byBet.has(x.betId)) byBet.set(x.betId, [])
    byBet.get(x.betId)!.push(x)
  }
  const live = a.results as Bet[]
  const done = r.results as Bet[]
  return html`
    ${
      live.length
        ? html`<div class="row g-3">
            ${live.map((b) => html`<div class="col-md-6 col-lg-4">${betCard(b, byBet.get(b.id) || [])}</div>`)}
          </div>`
        : html`<div class="pc-card p-4 pc-muted">No bets are open right now. Check back soon.</div>`
    }
    ${
      done.length
        ? html`<h2 class="h6 pc-muted mt-4 mb-2">Recently resolved</h2>
            <div class="list-group">
              ${done.map(
                (b) =>
                  html`<a class="list-group-item list-group-item-action pc-li" href="/bets/${b.id}"
                    >${b.title} <span class="pc-muted small">&middot; ${ago(b.resolvedAt || 0)}</span></a
                  >`,
              )}
            </div>`
        : ''
    }
  `
}

bets.get('/bets/:id', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const r = id && (await loadBet(c.env.DB, id))
  if (!r) return errorPage(c, 404, 'That bet does not exist.')
  const { bet, outs } = r
  const user = c.get('user')
  const db = c.env.DB
  const [h, pos] = await db.batch([
    db
      .prepare(
        'SELECT at, p FROM (SELECT at, p FROM history WHERE betId = ? ORDER BY at DESC LIMIT 400) ORDER BY at',
      )
      .bind(bet.id),
    db
      .prepare(
        'SELECT outcomeId, shares, spent FROM positions WHERE userId = ? AND betId = ? AND shares > 0.000001',
      )
      .bind(user?.id ?? 0, bet.id),
  ])
  const q = outs.map((o) => o.q)
  const p = prices(q, bet.b)
  const open = isOpen(bet)
  const end = bet.resolvedAt || Math.min(Date.now(), bet.closesAt)
  const mine = pos.results as { outcomeId: number; shares: number; spent: number }[]
  const winner = outs.find((o) => o.id === bet.winner)

  const rows = outs.map(
    (o, i) =>
      html`<div class="pc-out d-flex align-items-center gap-3 py-3">
        <span class="pc-sw pc-c${i % 8}"></span>
        <div class="flex-grow-1 fw-semibold min-w-0 pc-wrap">
          ${o.label}${bet.winner === o.id ? html` <span class="pc-chip pc-live ms-1">Winner</span>` : ''}
        </div>
        <div class="pc-chance">${pct(p[i])}</div>
        ${open ? html`<button type="button" class="btn btn-yes btn-sm text-nowrap" data-pick="${o.id}">Predict Points Here</button>` : ''}
      </div>`,
  )

  const myRows = mine.map((m) => {
    const i = outs.findIndex((o) => o.id === m.outcomeId)
    const val = Math.floor(sellValue(q, bet.b, i, m.shares))
    return html`<div class="d-flex align-items-center justify-content-between gap-2 py-2 border-top">
      <div>
        <div class="fw-semibold">${outs[i]?.label}</div>
        <div class="small pc-muted">Pays ${fmt(m.shares)} if right &middot; worth ${fmt(val)} now</div>
      </div>
      ${
        open
          ? html`<form method="post" action="/bets/${bet.id}/sell">
              ${csrfField(c)}<input type="hidden" name="outcome" value="${m.outcomeId}" />
              <button class="btn btn-text btn-sm">Cash out</button>
            </form>`
          : ''
      }
    </div>`
  })

  let panel: Html | string = ''
  if (open && !user)
    panel = html`<div class="pc-card p-3">
      <p class="mb-2">Sign in to place a bet. New accounts get 1,000 points.</p>
      <a class="btn btn-primary w-100" href="/login">Sign in</a>
    </div>`
  else if (open && user)
    panel = html`<form
      method="post"
      action="/bets/${bet.id}/buy"
      id="trade"
      class="pc-card p-3"
      data-b="${bet.b}"
      data-q="${JSON.stringify(q)}"
    >
      ${csrfField(c)}
      <label class="form-label small pc-muted" for="outcome">Outcome</label>
      <select class="form-select mb-3" name="outcome" id="outcome">
        ${outs.map((o, i) => html`<option value="${o.id}" data-i="${i}">${o.label} (${pct(p[i])})</option>`)}
      </select>
      <label class="form-label small pc-muted" for="amount">Points</label>
      <input
        class="form-control mb-2"
        type="number"
        name="amount"
        id="amount"
        min="1"
        max="${Math.min(user.points, maxTrade)}"
        step="1"
        required
        placeholder="0"
      />
      <div class="d-flex gap-2 mb-3">
        <button type="button" class="btn btn-text btn-sm" data-add="10">+10</button>
        <button type="button" class="btn btn-text btn-sm" data-add="100">+100</button>
        <button type="button" class="btn btn-text btn-sm" data-add="max">Max</button>
      </div>
      <div class="pc-payout mb-3">You'd get <strong id="payout">0</strong> points if right</div>
      <button class="btn btn-primary w-100">Place bet</button>
      <div class="small pc-muted mt-2">
        You have ${fmt(user.points)} points. Max ${fmt(maxTrade)} per bet.
      </div>
    </form>`

  const body = html` ${flash(c)}
    <div class="d-flex flex-wrap justify-content-between align-items-start gap-3 mb-3">
      <div>
        <div class="mb-2">${statusChip(bet)}</div>
        <h1 class="h3 mb-1">${bet.title}</h1>
        <div class="small pc-muted">
          ${fmt(bet.volume)} pts traded &middot; closes ${new Date(bet.closesAt).toUTCString()}
        </div>
      </div>
      ${open ? countdown(bet.closesAt) : ''}
    </div>
    ${winner ? html`<div class="alert alert-success">Resolved: <strong>${winner.label}</strong>. Winning shares paid out 1 point each.</div>` : ''}
    ${bet.status === 'cancelled' ? html`<div class="alert alert-secondary">This bet was cancelled and everyone got their points back.</div>` : ''}
    <div class="row g-4">
      <div class="col-lg-8">
        <div class="pc-card p-3 mb-3">
          ${legend(outs, p)}
          <div class="mt-2">${chart(h.results as any, outs, bet.b, end)}</div>
        </div>
        <div class="pc-card px-3 mb-3">${rows}</div>
        ${
          bet.descr
            ? html`<div class="pc-card p-3 mb-3">
                <h2 class="h6">Rules</h2>
                <p class="mb-0 pc-pre">${bet.descr}</p>
              </div>`
            : ''
        }
        ${await commentList(c, bet.id)}
      </div>
      <div class="col-lg-4">
        <div class="pc-sticky">
          ${panel}
          ${
            myRows.length
              ? html`<div class="pc-card p-3 mt-3">
                  <h2 class="h6 mb-1">Your bets</h2>
                  ${myRows}
                </div>`
              : ''
          }
        </div>
      </div>
    </div>`
  return c.html(
    page(c, bet.title, body, {
      desc: `${bet.title} Bet fake points on it at Port Called.`,
      turnstile: !!user,
    }),
  )
})

bets.post('/bets/:id/buy', async (c) => {
  const u = c.get('user')!
  const id = int(c.req.param('id'), 1, 1e12)
  if (!id) return errorPage(c, 404, 'That bet does not exist.')
  const back = (m: string) => c.redirect(`/bets/${id}?msg=${m}`)
  if (u.banned) return back('banned')
  if (await limited(c.env.RL_WRITE, 'u' + u.id)) return back('slow')
  const f = await c.req.parseBody()
  const amt = int(f.amount, 1, maxTrade)
  const oid = int(f.outcome, 1, 1e12)
  if (!amt || !oid) return back('bad')
  const db = c.env.DB
  const r = await loadBet(db, id)
  if (!r) return errorPage(c, 404, 'That bet does not exist.')
  if (!isOpen(r.bet)) return back('closed')
  const i = r.outs.findIndex((o) => o.id === oid)
  if (i < 0) return back('bad')
  if (amt > u.points) return back('broke')

  const q = r.outs.map((o) => o.q)
  const s = sharesFor(q, r.bet.b, i, amt)
  q[i] += s
  const t = Date.now()
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE bets SET version = CASE WHEN version = ? AND status = 'open' AND closesAt > ? THEN version + 1 ELSE -1 END,
           volume = volume + ? WHERE id = ?`,
        )
        .bind(r.bet.version, t, amt, id),
      db.prepare('UPDATE users SET points = points - ? WHERE id = ?').bind(amt, u.id),
      db.prepare('UPDATE outcomes SET q = q + ? WHERE id = ?').bind(s, oid),
      db
        .prepare(
          `INSERT INTO positions (userId, outcomeId, betId, shares, spent) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (userId, outcomeId) DO UPDATE SET shares = shares + excluded.shares, spent = spent + excluded.spent`,
        )
        .bind(u.id, oid, id, s, amt),
      db
        .prepare(
          'INSERT INTO trades (userId, betId, outcomeId, shares, points, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(u.id, id, oid, s, amt, t),
      db.prepare('INSERT INTO history (betId, at, p) VALUES (?, ?, ?)').bind(id, t, snap(prices(q, r.bet.b))),
    ])
  } catch (e) {
    const err = String(e)
    if (err.includes('CHECK')) return back(err.includes('points') ? 'broke' : 'moved')
    throw e
  }
  return back('bought')
})

bets.post('/bets/:id/sell', async (c) => {
  const u = c.get('user')!
  const id = int(c.req.param('id'), 1, 1e12)
  if (!id) return errorPage(c, 404, 'That bet does not exist.')
  const back = (m: string) => c.redirect(`/bets/${id}?msg=${m}`)
  if (u.banned) return back('banned')
  if (await limited(c.env.RL_WRITE, 'u' + u.id)) return back('slow')
  const f = await c.req.parseBody()
  const oid = int(f.outcome, 1, 1e12)
  if (!oid) return back('bad')
  const db = c.env.DB
  const r = await loadBet(db, id)
  if (!r) return errorPage(c, 404, 'That bet does not exist.')
  if (!isOpen(r.bet)) return back('closed')
  const i = r.outs.findIndex((o) => o.id === oid)
  const pos = await db
    .prepare('SELECT shares FROM positions WHERE userId = ? AND outcomeId = ?')
    .bind(u.id, oid)
    .first<{ shares: number }>()
  if (i < 0 || !pos || pos.shares <= 0.000001) return back('bad')

  const q = r.outs.map((o) => o.q)
  const n = pos.shares
  const val = Math.floor(sellValue(q, r.bet.b, i, n))
  q[i] -= n
  const t = Date.now()
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE bets SET version = CASE WHEN version = ? AND status = 'open' AND closesAt > ? THEN version + 1 ELSE -1 END
           WHERE id = ?`,
        )
        .bind(r.bet.version, t, id),
      db.prepare('UPDATE users SET points = points + ? WHERE id = ?').bind(val, u.id),
      db.prepare('UPDATE outcomes SET q = q - ? WHERE id = ?').bind(n, oid),
      db
        .prepare(
          'UPDATE positions SET shares = shares - ?, spent = MAX(spent - ?, 0) WHERE userId = ? AND outcomeId = ?',
        )
        .bind(n, val, u.id, oid),
      db
        .prepare(
          'INSERT INTO trades (userId, betId, outcomeId, shares, points, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(u.id, id, oid, -n, -val, t),
      db.prepare('INSERT INTO history (betId, at, p) VALUES (?, ?, ?)').bind(id, t, snap(prices(q, r.bet.b))),
    ])
  } catch (e) {
    if (String(e).includes('CHECK')) return back('moved')
    throw e
  }
  return back('sold')
})

bets.post('/claim', async (c) => {
  const u = c.get('user')!
  if (u.banned) return c.redirect('/me?msg=banned')
  if (await limited(c.env.RL_POINTS, 'u' + u.id)) return c.redirect('/me?msg=slow')
  const t = Date.now()
  // the WHERE does the real check, so double clicks / parallel requests cant claim twice
  const res = await c.env.DB.prepare(
    'UPDATE users SET points = points + ?, lastClaimAt = ? WHERE id = ? AND banned = 0 AND (lastClaimAt IS NULL OR lastClaimAt <= ?)',
  )
    .bind(dailyBonus, t, u.id, t - day)
    .run()
  if (!res.meta.changes) return c.redirect('/me?msg=early')
  await c.env.DB.prepare('INSERT INTO ledger (userId, delta, reason, createdAt) VALUES (?, ?, ?, ?)')
    .bind(u.id, dailyBonus, 'daily points', t)
    .run()
  return c.redirect('/me?msg=claimed')
})

bets.get('/me', async (c) => {
  const u = c.get('user')
  if (!u) return c.redirect('/login')
  const db = c.env.DB
  const [pos, led] = await db.batch([
    db
      .prepare(
        `SELECT p.shares, p.spent, o.label, b.id AS betId, b.title, b.status, b.winner, p.outcomeId
       FROM positions p JOIN outcomes o ON o.id = p.outcomeId JOIN bets b ON b.id = p.betId
       WHERE p.userId = ? AND p.shares > 0.000001 ORDER BY b.status = 'open' DESC, b.id DESC LIMIT 100`,
      )
      .bind(u.id),
    db
      .prepare('SELECT delta, reason, createdAt FROM ledger WHERE userId = ? ORDER BY id DESC LIMIT 25')
      .bind(u.id),
  ])
  const next = (u.lastClaimAt || 0) + day
  const canClaim = Date.now() >= next
  type P = {
    shares: number
    spent: number
    label: string
    betId: number
    title: string
    status: string
    winner: number | null
    outcomeId: number
  }
  const res = (p: P) =>
    p.status === 'resolved'
      ? p.winner === p.outcomeId
        ? html`<span class="pc-yes">Won ${fmt(p.shares)}</span>`
        : html`<span class="pc-no">Lost</span>`
      : p.status === 'cancelled'
        ? 'Refunded'
        : html`Pays ${fmt(p.shares)} if right`
  const body = html`${flash(c)}
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-3">
      <h1 class="h4 mb-0">My bets</h1>
      <div class="d-flex align-items-center gap-2">
        <span class="pc-chip">${fmt(u.points)} pts</span>
        ${
          canClaim
            ? html`<form method="post" action="/claim">
                ${csrfField(c)}<button class="btn btn-primary btn-sm">Claim daily ${dailyBonus}</button>
              </form>`
            : html`<span class="small pc-muted"
                >Next daily points ${new Date(next).toUTCString().slice(17, 22)} UTC</span
              >`
        }
      </div>
    </div>
    <div class="row g-4">
      <div class="col-lg-7">
        <div class="pc-card p-3">
          ${
            (pos.results as P[]).length
              ? (pos.results as P[]).map(
                  (p) =>
                    html`<div class="py-2 border-bottom pc-row">
                      <a href="/bets/${p.betId}">${p.title}</a>
                      <div class="small pc-muted">${p.label} &middot; ${res(p)}</div>
                    </div>`,
                )
              : html`<p class="pc-muted mb-0">No bets yet. <a href="/">Find one</a>.</p>`
          }
        </div>
      </div>
      <div class="col-lg-5">
        <div class="pc-card p-3">
          <h2 class="h6">Points history</h2>
          ${(led.results as { delta: number; reason: string; createdAt: number }[]).map(
            (l) =>
              html`<div class="d-flex justify-content-between small py-1">
                <span>${l.reason} <span class="pc-muted">&middot; ${ago(l.createdAt)}</span></span>
                <span class="${l.delta >= 0 ? 'pc-yes' : 'pc-no'}"
                  >${l.delta >= 0 ? '+' : ''}${fmt(l.delta)}</span
                >
              </div>`,
          )}
        </div>
      </div>
    </div>`
  return c.html(page(c, 'My bets', body))
})

bets.get('/leaderboard', async (c) => {
  const u = c.get('user')
  const db = c.env.DB
  const { results } = await db
    .prepare('SELECT id, username, points FROM users WHERE banned = 0 ORDER BY points DESC, id ASC LIMIT 100')
    .all<{ id: number; username: string; points: number }>()
  let me: Html | string = ''
  if (u && !u.banned && !results.some((r) => r.id === u.id)) {
    const r = await db
      .prepare(
        'SELECT COUNT(*) + 1 AS rank FROM users WHERE banned = 0 AND (points > ?1 OR (points = ?1 AND id < ?2))',
      )
      .bind(u.points, u.id)
      .first<{ rank: number }>()
    me = html`<div class="pc-card p-3 mb-3 d-flex justify-content-between">
      <span>You're #${fmt(r?.rank || 0)}</span><span class="fw-semibold">${fmt(u.points)} pts</span>
    </div>`
  }
  const body = html`<h1 class="h4 mb-3">Leaderboard</h1>
    ${me}
    <div class="pc-card">
      ${
        results.length
          ? results.map(
              (r, i) =>
                html`<div
                  class="d-flex align-items-center gap-3 px-3 py-2 pc-lb${u?.id === r.id ? ' pc-lb-me' : ''}"
                >
                  <span class="pc-rank">${i + 1}</span>${avatar(r.username)}
                  <span class="flex-grow-1 fw-semibold text-truncate">${r.username}</span>
                  <span class="fw-semibold">${fmt(r.points)}</span>
                </div>`,
            )
          : html`<p class="p-3 pc-muted mb-0">Nobody here yet.</p>`
      }
    </div>`
  return c.html(page(c, 'Leaderboard', body, { desc: 'Who has the most points on Port Called.' }))
})
