import { Hono } from 'hono'
import type { App } from './types'
import { page, html, errorPage } from './views'
import { getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { auth, session, csrf, loginPage, sessCookie } from './auth'
import { bets, betList } from './bets'
import { comments } from './comments'
import { admin } from './admin'
import { giveaways, giveawaysAdmin } from './giveaways'
import { tos, privacy } from './legal'
import { getBoard, boardCard, trackerPage, refreshTracker } from './tracker'

const app = new Hono<App>()

app.use('*', async (c, next) => {
  c.set('user', null)
  c.set('csrf', '')
  await next()
  const ga = c.env.GA_ID
    ? {
        s: ' https://www.googletagmanager.com',
        x: ' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com',
      }
    : { s: '', x: '' }
  const h = c.res.headers
  h.set(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self' https://cdn.jsdelivr.net https://challenges.cloudflare.com${ga.s}; ` +
      `style-src 'self' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self' data:${ga.x}; ` +
      `connect-src 'self'${ga.x}; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; ` +
      `form-action 'self'; frame-ancestors 'none'`,
  )
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('X-Frame-Options', 'DENY')
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()')
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
})

// logged out visitors get public pages from the edge cache for 30s. most traffic is logged out so this
// keeps d1 reads way down. anything with a session cookie skips it completely
const cacheable = /^\/(|tracker|leaderboard|giveaways|bets\/\d+|tos|privacy-policy)$/
app.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if (c.req.method !== 'GET' || c.env.NO_CACHE || getCookie(c, sessCookie) || !cacheable.test(url.pathname))
    return next()
  // key ignores junk query params, otherwise ?x=1, ?x=2... would each skip the cache and hit d1
  const key = new Request(
    url.origin + url.pathname + (url.searchParams.get('sort') === 'top' ? '?sort=top' : ''),
  )
  const hit = await caches.default.match(key)
  if (hit) {
    c.res = new Response(hit.body, hit)
    return
  }
  await next()
  if (c.res.status !== 200 || c.res.headers.has('set-cookie')) return
  const copy = new Response(c.res.clone().body, c.res)
  copy.headers.set('Cache-Control', 'public, s-maxage=30')
  c.executionCtx.waitUntil(caches.default.put(key, copy))
})

// nothing on this site needs more than a few kb, comments are 500 chars
app.use(
  '*',
  bodyLimit({ maxSize: 16 * 1024, onError: (c) => errorPage(c, 400, 'That request was too big.') }),
)
app.use('*', session)
app.use('*', csrf)
app.route('/auth', auth)
app.get('/login', loginPage)

app.get('/', async (c) => {
  const body = html`<div class="pc-hero mb-4">
      <h1 class="h3 mb-1">Port Called</h1>
      <p class="mb-0">Bet fake points on the GTA VI PC port scene. No real money, ever.</p>
    </div>
    <div class="row g-4">
      <div class="col-lg-8">${await betList(c)}</div>
      <div class="col-lg-4">${boardCard(await getBoard(c))}</div>
    </div>`
  return c.html(page(c, 'Bets', body))
})
app.route('/', bets)
app.route('/', comments)
app.route('/admin/giveaways', giveawaysAdmin)
app.route('/admin', admin)
app.route('/', giveaways)
app.get('/tracker', trackerPage)
app.get('/tos', tos)
app.get('/privacy-policy', privacy)

app.notFound((c) => errorPage(c, 404, "That page doesn't exist."))
app.onError((err, c) => {
  console.error(err)
  return errorPage(c, 500, 'Something broke on our end. Try again in a bit.')
})

export default {
  fetch: app.fetch,
  async scheduled(_ev, env, ctx) {
    ctx.waitUntil(refreshTracker(env))
    const t = Date.now()
    ctx.waitUntil(
      env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expiresAt < ?').bind(t),
        env.DB.prepare('DELETE FROM signups WHERE day < ?').bind(Math.floor(t / 864e5) - 2),
      ]),
    )
  },
} satisfies ExportedHandler<App['Bindings']>
