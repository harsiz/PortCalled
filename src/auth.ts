// oauth (github + discord), sessions, csrf. we only ever ask for the public profile
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { App, User } from './types'
import { page, html, errorPage } from './views'
import { token, sha256, hmac, ip, limited, day, randInt } from './util'
import { cleanName, badWord } from './text'
import { extraWords } from './comments'

type Ctx = Context<App>
type Profile = { id: string; name: string; createdAt: number }
type Provider = 'github' | 'discord'

export const sessCookie = '__Host-pc'
const stateCookie = 'pc_state'
const sessLen = 30 * day
const maxSignupsPerIp = 3

const cfg = {
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: '',
  },
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify',
  },
}

const redirectUri = (c: Ctx, p: Provider) => `${c.env.SITE_URL}/auth/${p}/callback`

function creds(c: Ctx, p: Provider) {
  return p === 'github'
    ? { id: c.env.GITHUB_CLIENT_ID, secret: c.env.GITHUB_CLIENT_SECRET }
    : { id: c.env.DISCORD_CLIENT_ID, secret: c.env.DISCORD_CLIENT_SECRET }
}

async function getProfile(p: Provider, accessToken: string): Promise<Profile | null> {
  if (p === 'github') {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        authorization: `Bearer ${accessToken}`,
        'user-agent': 'portcalled',
        accept: 'application/json',
      },
    })
    if (!res.ok) return null
    const u = (await res.json()) as { id?: number; login?: string; created_at?: string }
    if (!u.id || !u.login) return null
    return { id: String(u.id), name: u.login, createdAt: Date.parse(u.created_at || '') || Date.now() }
  }
  const res = await fetch('https://discord.com/api/users/@me', {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) return null
  const u = (await res.json()) as { id?: string; username?: string }
  if (!u.id || !/^\d{5,25}$/.test(u.id) || !u.username) return null
  // discord ids are snowflakes, the account creation time is baked into them
  const createdAt = Number((BigInt(u.id) >> 22n) + 1420070400000n)
  return { id: u.id, name: u.username, createdAt }
}

async function exchange(c: Ctx, p: Provider, code: string) {
  const { id, secret } = creds(c, p)
  const body = new URLSearchParams({
    client_id: id,
    client_secret: secret,
    code,
    redirect_uri: redirectUri(c, p),
    grant_type: 'authorization_code',
  })
  const res = await fetch(cfg[p].token, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!res.ok) return null
  const j = (await res.json()) as { access_token?: string }
  return j.access_token || null
}

function isAdminId(c: Ctx, p: Provider, id: string) {
  return (c.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .includes(`${p}:${id}`)
}

async function pickName(db: D1Database, base: string) {
  const taken = await db.prepare('SELECT 1 FROM users WHERE username = ?').bind(base).first()
  if (!taken) return base
  for (let i = 0; i < 20; i++) {
    const n = `${base}_${String(randInt(10000)).padStart(4, '0')}`
    if (!(await db.prepare('SELECT 1 FROM users WHERE username = ?').bind(n).first())) return n
  }
  return `${base}_${randInt(1e9)}`
}

type LoginResult = { userId: number } | { err: string }

export async function loginWith(c: Ctx, p: Provider, prof: Profile): Promise<LoginResult> {
  const db = c.env.DB
  const admin = isAdminId(c, p, prof.id) ? 1 : 0
  const old = await db
    .prepare('SELECT id, banned FROM users WHERE provider = ? AND providerId = ?')
    .bind(p, prof.id)
    .first<{ id: number; banned: number }>()
  if (old) {
    if (old.banned) return { err: 'This account has been suspended.' }
    if (admin) await db.prepare('UPDATE users SET isAdmin = 1 WHERE id = ?').bind(old.id).run()
    return { userId: old.id }
  }

  // anti alt stuff: provider account has to be a bit old, and only a few new accounts per ip per day
  const minAge = Number(c.env.MIN_ACCOUNT_AGE_DAYS || 30) * day
  if (!admin && Date.now() - prof.createdAt < minAge)
    return {
      err: `Your ${p === 'github' ? 'GitHub' : 'Discord'} account needs to be at least ${c.env.MIN_ACCOUNT_AGE_DAYS} days old to join. This keeps alt accounts out.`,
    }
  const today = Math.floor(Date.now() / day)
  const h = await hmac(c.env.SESSION_SECRET, ip(c))
  const row = await db
    .prepare(
      'INSERT INTO signups (hash, day, n) VALUES (?, ?, 1) ON CONFLICT (hash, day) DO UPDATE SET n = n + 1 RETURNING n',
    )
    .bind(h, today)
    .first<{ n: number }>()
  if (!admin && row && row.n > maxSignupsPerIp)
    return { err: 'Too many new accounts from this network today. Try again tomorrow.' }

  for (let tries = 0; tries < 3; tries++) {
    const name = await pickName(
      db,
      badWord(prof.name, await extraWords(db)) ? 'player' : cleanName(prof.name),
    )
    try {
      const u = await db
        .prepare(
          'INSERT INTO users (provider, providerId, username, isAdmin, createdAt) VALUES (?, ?, ?, ?, ?) RETURNING id, points',
        )
        .bind(p, prof.id, name, admin, Date.now())
        .first<{ id: number; points: number }>()
      await db
        .prepare('INSERT INTO ledger (userId, delta, reason, createdAt) VALUES (?, ?, ?, ?)')
        .bind(u!.id, u!.points, 'starting points', Date.now())
        .run()
      return { userId: u!.id }
    } catch (e) {
      // someone grabbed the same name a ms before us, just roll again
      if (!String(e).includes('UNIQUE')) throw e
    }
  }
  return { err: 'Could not create your account, try again.' }
}

export async function startSession(c: Ctx, userId: number) {
  const t = token()
  await c.env.DB.prepare('INSERT INTO sessions (id, userId, csrf, expiresAt) VALUES (?, ?, ?, ?)')
    .bind(await sha256(t), userId, token(24), Date.now() + sessLen)
    .run()
  setCookie(c, sessCookie, t, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    maxAge: sessLen / 1000,
  })
}

// runs on every request. one d1 read when theres a cookie, none when there isnt
export async function session(c: Ctx, next: Next) {
  const t = getCookie(c, sessCookie)
  if (t && t.length < 100) {
    const row = await c.env.DB.prepare(
      `SELECT u.id, u.username, u.points, u.isAdmin, u.banned, u.createdAt, u.lastClaimAt, s.csrf
       FROM sessions s JOIN users u ON u.id = s.userId WHERE s.id = ? AND s.expiresAt > ?`,
    )
      .bind(await sha256(t), Date.now())
      .first<User & { csrf: string }>()
    if (row) {
      const { csrf, ...user } = row
      c.set('user', user)
      c.set('csrf', csrf)
    }
  }
  await next()
}

// every non-GET needs a session + matching csrf token + same origin
export async function csrf(c: Ctx, next: Next) {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next()
  const origin = c.req.header('origin')
  // wrangler dev rewrites Origin to the route host, so the request's own origin counts too. same thing in prod
  if (origin && origin !== c.env.SITE_URL && origin !== new URL(c.req.url).origin)
    return errorPage(c, 403, 'Bad origin.')
  if (!c.get('user')) return errorPage(c, 403, 'You need to sign in first.')
  let sent = c.req.header('x-csrf') || ''
  if (!sent) {
    const ct = c.req.header('content-type') || ''
    if (ct.includes('form')) {
      const b = await c.req.parseBody()
      sent = typeof b._csrf === 'string' ? b._csrf : ''
    }
  }
  if (!sent || sent !== c.get('csrf'))
    return errorPage(c, 403, 'Your session expired, refresh the page and try again.')
  return next()
}

export const auth = new Hono<App>()

auth.get('/:p{github|discord}', async (c) => {
  const p = c.req.param('p') as Provider
  if (await limited(c.env.RL_AUTH, ip(c))) return errorPage(c, 429, 'Slow down a bit.')
  const state = token(16)
  setCookie(c, stateCookie, `${p}.${state}`, {
    path: '/auth',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    maxAge: 600,
  })
  const q = new URLSearchParams({
    client_id: creds(c, p).id,
    redirect_uri: redirectUri(c, p),
    state,
    response_type: 'code',
  })
  if (cfg[p].scope) q.set('scope', cfg[p].scope)
  return c.redirect(`${cfg[p].authorize}?${q}`)
})

auth.get('/:p{github|discord}/callback', async (c) => {
  const p = c.req.param('p') as Provider
  if (await limited(c.env.RL_AUTH, ip(c))) return errorPage(c, 429, 'Slow down a bit.')
  const saved = getCookie(c, stateCookie)
  deleteCookie(c, stateCookie, { path: '/auth', secure: true })
  const code = c.req.query('code')
  const state = c.req.query('state')
  if (!code || !state || saved !== `${p}.${state}`)
    return errorPage(c, 400, 'Login link expired, try signing in again.')

  const at = await exchange(c, p, code)
  const prof = at && (await getProfile(p, at))
  if (!prof) return errorPage(c, 400, 'Could not read your profile from the provider. Try again.')

  const res = await loginWith(c, p, prof)
  if ('err' in res) return errorPage(c, 403, res.err)
  await startSession(c, res.userId)
  return c.redirect('/')
})

auth.post('/logout', async (c) => {
  const t = getCookie(c, sessCookie)
  if (t)
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?')
      .bind(await sha256(t))
      .run()
  deleteCookie(c, sessCookie, { path: '/', secure: true })
  return c.redirect('/')
})

export function loginPage(c: Ctx) {
  if (c.get('user')) return c.redirect('/')
  return c.html(
    page(
      c,
      'Sign in',
      html`<div class="row justify-content-center">
        <div class="col-md-6 col-lg-5">
          <div class="pc-card p-4">
            <h1 class="h4 mb-3">Sign in</h1>
            <p class="pc-muted">
              New accounts start with 1,000 points. Your username comes from the account you sign in with.
            </p>
            <div class="d-grid gap-2">
              <a class="btn btn-primary" href="/auth/github">Continue with GitHub</a>
              <a class="btn btn-primary" href="/auth/discord">Continue with Discord</a>
            </div>
            <p class="small pc-muted mt-3 mb-0">
              We only read your public profile (id and username). By signing in you agree to the
              <a href="/tos">Terms</a> and <a href="/privacy-policy">Privacy Policy</a>.
            </p>
          </div>
        </div>
      </div>`,
    ),
  )
}
