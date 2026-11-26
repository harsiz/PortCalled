// admin panel. anyone who isnt an admin just gets a 404 so the routes dont advertise themselves
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { App } from './types'
import { page, html, csrfField, fmt, ago, errorPage, type Html } from './views'
import { createBet, resolveBet, cancelBet, flash, type Bet, type Outcome } from './bets'
import { int } from './util'

type Ctx = Context<App>

// admin text still gets escaped on output, this just strips control chars and caps length
export function plain(v: unknown, max: number, lines = false) {
  let s = String(typeof v === 'string' ? v : '')
    .replace(/\r\n?/g, '\n')
    .replace(lines ? /[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g : /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .trim()
  if (lines) s = s.replace(/\n{3,}/g, '\n\n')
  return s.slice(0, max)
}

// "2026-12-31T23:59" from a datetime-local input, read as UTC
export function utc(v: unknown) {
  const s = String(v || '')
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return null
  const t = Date.parse(s + ':00Z')
  return Number.isFinite(t) ? t : null
}

const msgs: Record<string, [string, string]> = {
  created: ['success', 'Bet created.'],
  resolved: ['success', 'Bet resolved and paid out.'],
  cancelled: ['success', 'Bet cancelled and refunded.'],
  closedbet: ['success', 'Trading closed.'],
  nope: ['danger', "Couldn't do that. It might already be resolved or cancelled."],
  invalid: [
    'danger',
    'Check the form: title 3 to 140 chars, 2 to 8 outcomes (40 chars max each, no duplicates), a future close date, liquidity 50 to 100,000.',
  ],
  points: ['success', 'Points updated.'],
  banned: ['success', 'User banned and signed out.'],
  unbanned: ['success', 'User unbanned.'],
  word: ['success', 'Word list updated.'],
  badword: ['danger', 'Words need at least 2 letters (a-z), max 40 chars.'],
  gcreated: ['success', 'Giveaway created.'],
  ginvalid: [
    'danger',
    'Check the form: title 3 to 100 chars, prize 1 to 1,000,000, 1 to 500 winners, a future end date.',
  ],
  drawn: ['success', 'Winners drawn and paid.'],
}

function amsg(c: Ctx) {
  const m = msgs[c.req.query('m') || '']
  return m ? html`<div class="alert alert-${m[0]} py-2">${m[1]}</div>` : flash(c)
}

const tabs: [string, string][] = [
  ['/admin', 'Bets'],
  ['/admin/users', 'Users'],
  ['/admin/giveaways', 'Giveaways'],
  ['/admin/words', 'Blocked words'],
]

export function shell(c: Ctx, title: string, body: Html) {
  const path = new URL(c.req.url).pathname
  return c.html(
    page(
      c,
      `Admin: ${title}`,
      html`<h1 class="h4 mb-3">Admin</h1>
        <ul class="nav nav-pills mb-3 pc-tabs">
          ${tabs.map(([h, l]) => html`<li class="nav-item"><a class="nav-link${path === h ? ' active' : ''}" href="${h}">${l}</a></li>`)}
        </ul>
        ${amsg(c)} ${body}`,
    ),
  )
}

export const admin = new Hono<App>()

admin.use('*', async (c, next) => {
  if (!c.get('user')?.isAdmin) return errorPage(c, 404, "That page doesn't exist.")
  await next()
})

admin.get('/', async (c) => {
  const db = c.env.DB
  const [st, b, o] = await db.batch([
    db.prepare(
      "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM bets WHERE status = 'open') AS open, (SELECT COALESCE(SUM(points), 0) FROM users) AS pts",
    ),
    db.prepare(
      "SELECT * FROM bets ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'closed' THEN 1 ELSE 2 END, id DESC LIMIT 100",
    ),
    db.prepare(
      'SELECT o.id, o.betId, o.label FROM outcomes o JOIN (SELECT id FROM bets ORDER BY id DESC LIMIT 100) b ON b.id = o.betId ORDER BY o.pos',
    ),
  ])
  const s = st.results[0] as { users: number; open: number; pts: number }
  const outs = o.results as (Outcome & { betId: number })[]
  const soon = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 16)

  const row = (bt: Bet) => {
    const mine = outs.filter((x) => x.betId === bt.id)
    const live = bt.status === 'open' || bt.status === 'closed'
    return html`<div class="py-3 pc-build">
      <div class="d-flex flex-wrap justify-content-between gap-2">
        <div>
          <a class="fw-semibold" href="/bets/${bt.id}">#${bt.id} ${bt.title}</a>
          <div class="small pc-muted">
            ${bt.status} &middot; ${fmt(bt.volume)} pts traded &middot; closes
            ${new Date(bt.closesAt).toISOString().slice(0, 16).replace('T', ' ')} UTC
            ${bt.winner ? html` &middot; winner: ${mine.find((x) => x.id === bt.winner)?.label}` : ''}
          </div>
        </div>
        ${
          live
            ? html`<div class="d-flex flex-wrap gap-2 align-items-center">
                ${
                  bt.status === 'open'
                    ? html`<form method="post" action="/admin/bets/${bt.id}/close">
                        ${csrfField(c)}<button class="btn btn-text btn-sm">Close trading</button>
                      </form>`
                    : ''
                }
                <form
                  method="post"
                  action="/admin/bets/${bt.id}/resolve"
                  class="d-flex gap-2"
                  data-confirm="Resolve and pay out? This can't be undone."
                >
                  ${csrfField(c)}
                  <select name="outcome" class="form-select form-select-sm" aria-label="Winner">
                    ${mine.map((x) => html`<option value="${x.id}">${x.label}</option>`)}
                  </select>
                  <button class="btn btn-primary btn-sm">Resolve</button>
                </form>
                <form
                  method="post"
                  action="/admin/bets/${bt.id}/cancel"
                  data-confirm="Cancel this bet and refund everyone?"
                >
                  ${csrfField(c)}<button class="btn btn-text btn-sm">Cancel</button>
                </form>
              </div>`
            : ''
        }
      </div>
    </div>`
  }

  return shell(
    c,
    'Bets',
    html`<div class="row g-3 mb-3">
        <div class="col-4">
          <div class="pc-card p-3">
            <div class="small pc-muted">Users</div>
            <div class="h5 mb-0">${fmt(s.users)}</div>
          </div>
        </div>
        <div class="col-4">
          <div class="pc-card p-3">
            <div class="small pc-muted">Open bets</div>
            <div class="h5 mb-0">${fmt(s.open)}</div>
          </div>
        </div>
        <div class="col-4">
          <div class="pc-card p-3">
            <div class="small pc-muted">Points out there</div>
            <div class="h5 mb-0">${fmt(s.pts)}</div>
          </div>
        </div>
      </div>
      <div class="row g-4">
        <div class="col-lg-5">
          <form method="post" action="/admin/bets" class="pc-card p-3">
            ${csrfField(c)}
            <h2 class="h6">New bet</h2>
            <label class="form-label small pc-muted" for="title">Question</label>
            <input
              class="form-control mb-2"
              id="title"
              name="title"
              maxlength="140"
              required
              placeholder="Will any build hit 30 fps before Dec 31?"
            />
            <label class="form-label small pc-muted" for="descr">Rules (how it resolves)</label>
            <textarea class="form-control mb-2" id="descr" name="descr" rows="3" maxlength="2000"></textarea>
            <label class="form-label small pc-muted" for="outcomes">Outcomes, one per line (2 to 8)</label>
            <textarea class="form-control mb-2" id="outcomes" name="outcomes" rows="3" required>
Yes
No</textarea>
            <div class="row g-2">
              <div class="col-7">
                <label class="form-label small pc-muted" for="closes">Trading closes (UTC)</label>
                <input
                  class="form-control mb-2"
                  type="datetime-local"
                  id="closes"
                  name="closes"
                  required
                  value="${soon}"
                />
              </div>
              <div class="col-5">
                <label class="form-label small pc-muted" for="b">Liquidity</label>
                <input
                  class="form-control mb-2"
                  type="number"
                  id="b"
                  name="b"
                  min="50"
                  max="100000"
                  value="1000"
                  required
                />
              </div>
            </div>
            <p class="small pc-muted">
              Higher liquidity means odds move slower. 1,000 is a good default, use less for niche bets.
            </p>
            <button class="btn btn-primary w-100">Create bet</button>
          </form>
        </div>
        <div class="col-lg-7">
          <div class="pc-card px-3">
            ${(b.results as Bet[]).length ? (b.results as Bet[]).map(row) : html`<p class="py-3 pc-muted mb-0">No bets yet.</p>`}
          </div>
        </div>
      </div>`,
  )
})

admin.post('/bets', async (c) => {
  const f = await c.req.parseBody()
  const title = plain(f.title, 140)
  const descr = plain(f.descr, 2000, true)
  const labels = String(typeof f.outcomes === 'string' ? f.outcomes : '')
    .split(/\r?\n/)
    .map((l) => plain(l, 1000))
    .filter(Boolean)
  const closesAt = utc(f.closes)
  const b = int(f.b, 50, 100000)
  const uniq = new Set(labels.map((l) => l.toLowerCase())).size === labels.length
  if (
    title.length < 3 ||
    labels.length < 2 ||
    labels.length > 8 ||
    labels.some((l) => l.length > 40) ||
    !uniq ||
    !closesAt ||
    closesAt <= Date.now() ||
    !b
  )
    return c.redirect('/admin?m=invalid')
  await createBet(c.env.DB, { title, descr, labels, closesAt, b })
  return c.redirect('/admin?m=created')
})

admin.post('/bets/:id/close', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const r =
    id &&
    (await c.env.DB.prepare("UPDATE bets SET status = 'closed' WHERE id = ? AND status = 'open'")
      .bind(id)
      .run())
  return c.redirect(r && r.meta.changes ? '/admin?m=closedbet' : '/admin?m=nope')
})

admin.post('/bets/:id/resolve', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const oid = int((await c.req.parseBody()).outcome, 1, 1e12)
  const ok = id && oid && (await resolveBet(c.env.DB, id, oid))
  return c.redirect(ok ? '/admin?m=resolved' : '/admin?m=nope')
})

admin.post('/bets/:id/cancel', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const ok = id && (await cancelBet(c.env.DB, id))
  return c.redirect(ok ? '/admin?m=cancelled' : '/admin?m=nope')
})

admin.get('/users', async (c) => {
  const q = plain(c.req.query('q'), 40)
  // escape LIKE wildcards so searching "_" doesnt match everything
  const like = '%' + q.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'
  const { results } = await c.env.DB.prepare(
    "SELECT id, provider, username, points, isAdmin, banned, createdAt FROM users WHERE username LIKE ? ESCAPE '\\' ORDER BY points DESC LIMIT 50",
  )
    .bind(like)
    .all<{
      id: number
      provider: string
      username: string
      points: number
      isAdmin: number
      banned: number
      createdAt: number
    }>()
  const row = (u: (typeof results)[number]) =>
    html`<div class="py-3 pc-build">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <span class="fw-semibold">${u.username}</span>
          ${u.isAdmin ? html`<span class="pc-chip ms-1">admin</span>` : ''}
          ${u.banned ? html`<span class="pc-chip pc-no ms-1">banned</span>` : ''}
          <div class="small pc-muted">
            #${u.id} &middot; ${u.provider} &middot; joined ${ago(u.createdAt)} &middot; ${fmt(u.points)} pts
          </div>
        </div>
        <div class="d-flex flex-wrap gap-2">
          <form method="post" action="/admin/users/${u.id}/points" class="d-flex gap-2">
            ${csrfField(c)}
            <input
              class="form-control form-control-sm pc-w-num"
              type="number"
              name="delta"
              required
              placeholder="+/- pts"
              aria-label="Points to add or remove"
            />
            <input
              class="form-control form-control-sm"
              name="reason"
              maxlength="80"
              placeholder="Reason"
              aria-label="Reason"
            />
            <button class="btn btn-primary btn-sm">Apply</button>
          </form>
          ${
            u.isAdmin
              ? ''
              : html`<form
                  method="post"
                  action="/admin/users/${u.id}/${u.banned ? 'unban' : 'ban'}"
                  ${u.banned ? '' : html`data-confirm="Ban ${u.username}?"`}
                >
                  ${csrfField(c)}<button class="btn btn-text btn-sm">${u.banned ? 'Unban' : 'Ban'}</button>
                </form>`
          }
        </div>
      </div>
    </div>`
  return shell(
    c,
    'Users',
    html`<form class="d-flex gap-2 mb-3" method="get" action="/admin/users">
        <input
          class="form-control"
          name="q"
          value="${q}"
          placeholder="Search usernames"
          aria-label="Search usernames"
        />
        <button class="btn btn-primary">Search</button>
      </form>
      <div class="pc-card px-3">
        ${results.length ? results.map(row) : html`<p class="py-3 pc-muted mb-0">No users found.</p>`}
      </div>`,
  )
})

admin.post('/users/:id/points', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const f = await c.req.parseBody()
  const d = int(f.delta, -1e9, 1e9)
  if (!id || !d) return c.redirect('/admin/users?m=nope')
  const reason = plain(f.reason, 80) || (d > 0 ? 'bonus' : 'adjustment')
  const db = c.env.DB
  const old = await db.prepare('SELECT points FROM users WHERE id = ?').bind(id).first<{ points: number }>()
  if (!old) return c.redirect('/admin/users?m=nope')
  // never below 0, ledger gets what actually changed
  const now = await db
    .prepare('UPDATE users SET points = MAX(points + ?, 0) WHERE id = ? RETURNING points')
    .bind(d, id)
    .first<{ points: number }>()
  await db
    .prepare('INSERT INTO ledger (userId, delta, reason, createdAt) VALUES (?, ?, ?, ?)')
    .bind(id, now!.points - old.points, `admin: ${reason}`, Date.now())
    .run()
  return c.redirect('/admin/users?m=points')
})

admin.post('/users/:id/ban', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  if (!id) return c.redirect('/admin/users?m=nope')
  const db = c.env.DB
  await db.batch([
    db.prepare('UPDATE users SET banned = 1 WHERE id = ? AND isAdmin = 0').bind(id),
    db
      .prepare(
        'DELETE FROM sessions WHERE userId = ? AND userId NOT IN (SELECT id FROM users WHERE isAdmin = 1)',
      )
      .bind(id),
  ])
  return c.redirect('/admin/users?m=banned')
})

admin.post('/users/:id/unban', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  if (id) await c.env.DB.prepare('UPDATE users SET banned = 0 WHERE id = ?').bind(id).run()
  return c.redirect('/admin/users?m=unbanned')
})

admin.get('/words', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT word, addedAt FROM badWords ORDER BY addedAt DESC').all<{
    word: string
    addedAt: number
  }>()
  return shell(
    c,
    'Blocked words',
    html`<div class="row g-4">
      <div class="col-lg-5">
        <form method="post" action="/admin/words" class="pc-card p-3">
          ${csrfField(c)}
          <h2 class="h6">Block a word</h2>
          <p class="small pc-muted">
            Applies to comments and new usernames, on top of the built in slur list. Matching ignores case,
            spaces, dots, repeated letters and leetspeak (3 = e, 0 = o and so on). End a word with * to only
            block it as a whole word, which is safer for short words.
          </p>
          <input
            class="form-control mb-2"
            name="word"
            maxlength="40"
            required
            placeholder="word or word*"
            aria-label="Word"
          />
          <button class="btn btn-primary w-100">Add</button>
        </form>
      </div>
      <div class="col-lg-7">
        <div class="pc-card px-3">
          ${
            results.length
              ? results.map(
                  (w) =>
                    html`<div class="d-flex justify-content-between align-items-center py-2 pc-build">
                      <code>${w.word}</code>
                      <form method="post" action="/admin/words/delete">
                        ${csrfField(c)}<input type="hidden" name="word" value="${w.word}" /><button
                          class="btn btn-text btn-sm"
                        >
                          Remove
                        </button>
                      </form>
                    </div>`,
                )
              : html`<p class="py-3 pc-muted mb-0">No extra words yet. The built in list is always on.</p>`
          }
        </div>
      </div>
    </div>`,
  )
})

admin.post('/words', async (c) => {
  const w = plain((await c.req.parseBody()).word, 40).toLowerCase()
  if ((w.replace(/\*$/, '').match(/[a-z0-9@$!|+]/g) || []).length < 2)
    return c.redirect('/admin/words?m=badword')
  await c.env.DB.prepare('INSERT OR IGNORE INTO badWords (word, addedAt) VALUES (?, ?)')
    .bind(w, Date.now())
    .run()
  return c.redirect('/admin/words?m=word')
})

admin.post('/words/delete', async (c) => {
  const w = plain((await c.req.parseBody()).word, 40)
  await c.env.DB.prepare('DELETE FROM badWords WHERE word = ?').bind(w).run()
  return c.redirect('/admin/words?m=word')
})
