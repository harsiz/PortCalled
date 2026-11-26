// giveaways: users enter (turnstile + account at least a day old), admin draws random winners who get the prize
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { App } from './types'
import { page, html, csrfField, fmt, ago, errorPage } from './views'
import { flash } from './bets'
import { shell, plain, utc } from './admin'
import { int, limited, ip, turnstileOk, randInt, day } from './util'

type Ctx = Context<App>
type G = {
  id: number
  title: string
  prize: number
  winners: number
  endsAt: number
  status: string
  createdAt: number
  n: number
  mine: number
}

export const minAge = day

// picks k distinct items, partial fisher-yates with crypto randomness
export function pick<T>(a: T[], k: number) {
  const x = a.slice()
  const n = Math.min(k, x.length)
  for (let i = 0; i < n; i++) {
    const j = i + randInt(x.length - i)
    ;[x[i], x[j]] = [x[j], x[i]]
  }
  return x.slice(0, n)
}

export async function draw(db: D1Database, id: number) {
  const g = await db
    .prepare("SELECT prize, winners, title FROM giveaways WHERE id = ? AND status = 'open'")
    .bind(id)
    .first<{ prize: number; winners: number; title: string }>()
  if (!g) return null
  const { results } = await db
    .prepare(
      'SELECT e.userId FROM entries e JOIN users u ON u.id = e.userId WHERE e.giveawayId = ? AND u.banned = 0',
    )
    .bind(id)
    .all<{ userId: number }>()
  const won = pick(
    results.map((r) => r.userId),
    g.winners,
  )
  const ids = JSON.stringify(won)
  const t = Date.now()
  try {
    await db.batch([
      // same trick as bets: 'x' fails the CHECK so a giveaway can never be drawn twice
      db
        .prepare(
          "UPDATE giveaways SET status = CASE WHEN status = 'open' THEN 'drawn' ELSE 'x' END, drawnAt = ? WHERE id = ?",
        )
        .bind(t, id),
      db
        .prepare(
          'UPDATE entries SET won = 1 WHERE giveawayId = ? AND userId IN (SELECT value FROM json_each(?))',
        )
        .bind(id, ids),
      db
        .prepare('UPDATE users SET points = points + ? WHERE id IN (SELECT value FROM json_each(?))')
        .bind(g.prize, ids),
      db
        .prepare(
          'INSERT INTO ledger (userId, delta, reason, createdAt) SELECT value, ?, ?, ? FROM json_each(?)',
        )
        .bind(g.prize, `won giveaway: ${g.title}`.slice(0, 120), t, ids),
    ])
  } catch (e) {
    if (String(e).includes('CHECK')) return null
    throw e
  }
  return won
}

export const giveaways = new Hono<App>()

giveaways.get('/giveaways', async (c) => {
  const u = c.get('user')
  const db = c.env.DB
  const [open, past, wins] = await db.batch([
    db
      .prepare(
        `SELECT g.*, (SELECT COUNT(*) FROM entries e WHERE e.giveawayId = g.id) AS n,
         EXISTS (SELECT 1 FROM entries e WHERE e.giveawayId = g.id AND e.userId = ?) AS mine
         FROM giveaways g WHERE g.status = 'open' ORDER BY g.endsAt`,
      )
      .bind(u?.id ?? 0),
    db.prepare(
      `SELECT g.*, (SELECT COUNT(*) FROM entries e WHERE e.giveawayId = g.id) AS n, 0 AS mine
       FROM giveaways g WHERE g.status = 'drawn' ORDER BY g.drawnAt DESC LIMIT 10`,
    ),
    db.prepare(
      `SELECT e.giveawayId, u.username FROM entries e JOIN users u ON u.id = e.userId
       WHERE e.won = 1 AND e.giveawayId IN (SELECT id FROM giveaways WHERE status = 'drawn' ORDER BY drawnAt DESC LIMIT 10)`,
    ),
  ])
  const winners = wins.results as { giveawayId: number; username: string }[]
  const now = Date.now()
  const tooNew = !!u && now - u.createdAt < minAge

  const card = (g: G) => {
    const ended = g.endsAt <= now
    let action
    if (!u) action = html`<a class="btn btn-primary btn-sm" href="/login">Sign in to enter</a>`
    else if (g.mine) action = html`<span class="pc-chip pc-live">You're in</span>`
    else if (ended) action = html`<span class="pc-chip">Entries closed</span>`
    else if (u.banned) action = ''
    else if (tooNew)
      action = html`<span class="small pc-muted">Your account needs to be a day old to enter.</span>`
    else
      action = html`<form
        method="post"
        action="/giveaways/${g.id}/enter"
        class="d-flex flex-wrap align-items-center gap-2"
      >
        ${csrfField(c)}
        <div
          class="cf-turnstile"
          data-sitekey="${c.env.TURNSTILE_SITE_KEY}"
          data-theme="dark"
          data-size="compact"
        ></div>
        <button class="btn btn-primary btn-sm">Enter</button>
      </form>`
    return html`<div class="pc-card p-3 mb-3">
      <div class="d-flex flex-wrap justify-content-between gap-3">
        <div>
          <h2 class="h5 mb-1">${g.title}</h2>
          <div class="small pc-muted">
            ${fmt(g.prize)} pts each for ${g.winners} ${g.winners === 1 ? 'winner' : 'winners'} &middot;
            ${fmt(g.n)} entered &middot;
            ${ended ? 'ended, drawing soon' : 'ends ' + new Date(g.endsAt).toUTCString().slice(0, 22) + ' UTC'}
          </div>
        </div>
        <div>${action}</div>
      </div>
    </div>`
  }

  const body = html`${flash(c)}
    <h1 class="h4 mb-1">Giveaways</h1>
    <p class="pc-muted">
      Free points, one entry per account. Accounts need to be at least a day old, and alts get banned.
    </p>
    ${(open.results as G[]).length ? (open.results as G[]).map(card) : html`<div class="pc-card p-3 mb-3 pc-muted">No giveaways running right now.</div>`}
    ${
      (past.results as G[]).length
        ? html`<h2 class="h6 pc-muted mt-4">Past giveaways</h2>
            <div class="pc-card px-3">
              ${(past.results as G[]).map(
                (g) =>
                  html`<div class="py-2 pc-build">
                    <div class="fw-semibold">${g.title}</div>
                    <div class="small pc-muted">
                      ${fmt(g.prize)} pts &middot; ${fmt(g.n)} entered &middot; won by
                      ${
                        winners
                          .filter((w) => w.giveawayId === g.id)
                          .map((w) => w.username)
                          .join(', ') || 'nobody'
                      }
                    </div>
                  </div>`,
              )}
            </div>`
        : ''
    }`
  return c.html(page(c, 'Giveaways', body, { turnstile: !!u }))
})

giveaways.post('/giveaways/:id/enter', async (c) => {
  const u = c.get('user')!
  const id = int(c.req.param('id'), 1, 1e12)
  if (!id) return errorPage(c, 404, 'That giveaway does not exist.')
  const back = (m: string) => c.redirect(`/giveaways?msg=${m}`)
  if (u.banned) return back('banned')
  if (Date.now() - u.createdAt < minAge) return back('young')
  if (await limited(c.env.RL_POINTS, 'u' + u.id)) return back('slow')
  const f = await c.req.parseBody()
  if (!(await turnstileOk(c.env.TURNSTILE_SECRET, f['cf-turnstile-response'], ip(c)))) return back('captcha')
  const t = Date.now()
  // insert only if its still open, PK stops double entries
  const r = await c.env.DB.prepare(
    "INSERT OR IGNORE INTO entries (giveawayId, userId, createdAt) SELECT id, ?, ? FROM giveaways WHERE id = ? AND status = 'open' AND endsAt > ?",
  )
    .bind(u.id, t, id, t)
    .run()
  return back(r.meta.changes ? 'entered' : 'gclosed')
})

// mounted at /admin/giveaways. checks admin itself too, dont rely on mount order
export const giveawaysAdmin = new Hono<App>()

giveawaysAdmin.use('*', async (c, next) => {
  if (!c.get('user')?.isAdmin) return errorPage(c, 404, "That page doesn't exist.")
  await next()
})

giveawaysAdmin.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT g.*, (SELECT COUNT(*) FROM entries e WHERE e.giveawayId = g.id) AS n, 0 AS mine
     FROM giveaways g ORDER BY g.status = 'open' DESC, g.id DESC LIMIT 50`,
  ).all<G>()
  const soon = new Date(Date.now() + 3 * day).toISOString().slice(0, 16)
  return shell(
    c,
    'Giveaways',
    html`<div class="row g-4">
      <div class="col-lg-5">
        <form method="post" action="/admin/giveaways" class="pc-card p-3">
          ${csrfField(c)}
          <h2 class="h6">New giveaway</h2>
          <label class="form-label small pc-muted" for="gtitle">Title</label>
          <input
            class="form-control mb-2"
            id="gtitle"
            name="title"
            maxlength="100"
            required
            placeholder="Launch week giveaway"
          />
          <div class="row g-2">
            <div class="col-6">
              <label class="form-label small pc-muted" for="prize">Points per winner</label>
              <input
                class="form-control mb-2"
                type="number"
                id="prize"
                name="prize"
                min="1"
                max="1000000"
                value="1000"
                required
              />
            </div>
            <div class="col-6">
              <label class="form-label small pc-muted" for="winners">Winners</label>
              <input
                class="form-control mb-2"
                type="number"
                id="winners"
                name="winners"
                min="1"
                max="500"
                value="5"
                required
              />
            </div>
          </div>
          <label class="form-label small pc-muted" for="ends">Entries close (UTC)</label>
          <input
            class="form-control mb-3"
            type="datetime-local"
            id="ends"
            name="ends"
            value="${soon}"
            required
          />
          <button class="btn btn-primary w-100">Create giveaway</button>
        </form>
      </div>
      <div class="col-lg-7">
        <div class="pc-card px-3">
          ${
            results.length
              ? results.map(
                  (g) =>
                    html`<div
                      class="d-flex flex-wrap justify-content-between align-items-center gap-2 py-3 pc-build"
                    >
                      <div>
                        <div class="fw-semibold">${g.title}</div>
                        <div class="small pc-muted">
                          ${g.status} &middot; ${fmt(g.prize)} pts x ${g.winners} &middot; ${fmt(g.n)} entered
                          &middot;
                          ${g.endsAt > Date.now() ? 'ends ' + new Date(g.endsAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'ended ' + ago(g.endsAt)}
                        </div>
                      </div>
                      ${
                        g.status === 'open'
                          ? html`<form
                              method="post"
                              action="/admin/giveaways/${g.id}/draw"
                              data-confirm="Draw winners and pay them now?"
                            >
                              ${csrfField(c)}<button class="btn btn-primary btn-sm">Draw winners</button>
                            </form>`
                          : ''
                      }
                    </div>`,
                )
              : html`<p class="py-3 pc-muted mb-0">No giveaways yet.</p>`
          }
        </div>
      </div>
    </div>`,
  )
})

giveawaysAdmin.post('/', async (c) => {
  const f = await c.req.parseBody()
  const title = plain(f.title, 100)
  const prize = int(f.prize, 1, 1000000)
  const winners = int(f.winners, 1, 500)
  const endsAt = utc(f.ends)
  if (title.length < 3 || !prize || !winners || !endsAt || endsAt <= Date.now())
    return c.redirect('/admin/giveaways?m=ginvalid')
  await c.env.DB.prepare(
    'INSERT INTO giveaways (title, prize, winners, endsAt, createdAt) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(title, prize, winners, endsAt, Date.now())
    .run()
  return c.redirect('/admin/giveaways?m=gcreated')
})

giveawaysAdmin.post('/:id/draw', async (c) => {
  const id = int(c.req.param('id'), 1, 1e12)
  const won = id && (await draw(c.env.DB, id))
  return c.redirect(won ? '/admin/giveaways?m=drawn' : '/admin/giveaways?m=nope')
})
