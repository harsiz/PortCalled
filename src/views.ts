// page shell + shared bits. everything goes through hono's html`` so interpolated stuff gets escaped
import { html, raw } from 'hono/html'
import type { Context } from 'hono'
import type { App } from './types'

export type Html = ReturnType<typeof html>
type Ctx = Context<App>

const bsCss = 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/dist/css/bootstrap.min.css'
const bsCssSri = 'sha384-sRIl4kxILFvY47J16cr9ZwB07vP4J8+LH7qKQnuqkuIAvNWLzeN8tE5YBujZqJLB'
const bsJs = 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/dist/js/bootstrap.bundle.min.js'
const bsJsSri = 'sha384-FKyoEForCGlyvwx9Hj09JcYn3nv7wiPVlz7YYwJrWVcXK/BmnVDxM+D2scQbITxI'
const fontCss = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/mona-sans@5.2.8/index.css'
const fontSri = 'sha384-5tqU5kepMXgiNlUIN9GcNdStjPIQuekGAD6Lzjb+tc0+jxo0i3q0nXN1kVGDpFNn'

// bump this when app.css / app.js change, static files are cached for a week
export const v = '11'

export const disclaimer =
  'This is a fan-made site pulling from another fan-made tracker. This is not affiliated with or endorsed by Rockstar Games, Take-Two, Microsoft or other partners. Grand Theft Auto and related marks belong exclusively to the owners. This site does NOT host, share links to or distribute any game files, keys or executables.'

type Opts = { desc?: string; turnstile?: boolean }

export function page(c: Ctx, title: string, body: Html, opts: Opts = {}) {
  const user = c.get('user')
  const ga = c.env.GA_ID
  return html`<!doctype html>
    <html lang="en" data-bs-theme="dark">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} | Port Called</title>
        <meta
          name="description"
          content="${opts.desc || 'Bet fake points on the GTA VI PC port scene. No real money, ever.'}"
        />
        <meta name="theme-color" content="#0e1116" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="${fontCss}" integrity="${fontSri}" crossorigin="anonymous" />
        <link rel="stylesheet" href="${bsCss}" integrity="${bsCssSri}" crossorigin="anonymous" />
        <link rel="stylesheet" href="/static/app.css?v=${v}" />
        ${
          ga
            ? html`<script async src="https://www.googletagmanager.com/gtag/js?id=${ga}"></script>
                <script src="/static/ga.js?v=${v}" data-id="${ga}"></script>`
            : ''
        }
      </head>
      <body data-csrf="${c.get('csrf') || ''}">
        <nav class="navbar navbar-expand-md sticky-top pc-nav">
          <div class="container">
            <a class="navbar-brand d-flex align-items-center gap-2" href="/"
              ><span class="pc-dot"></span>Port Called</a
            >
            <button
              class="navbar-toggler"
              type="button"
              data-bs-toggle="collapse"
              data-bs-target="#nav"
              aria-label="Menu"
            >
              <span class="navbar-toggler-icon"></span>
            </button>
            <div class="collapse navbar-collapse" id="nav">
              <ul class="navbar-nav me-auto">
                <li class="nav-item"><a class="nav-link" href="/">Bets</a></li>
                <li class="nav-item"><a class="nav-link" href="/tracker">Port board</a></li>
                <li class="nav-item"><a class="nav-link" href="/leaderboard">Leaderboard</a></li>
                <li class="nav-item"><a class="nav-link" href="/giveaways">Giveaways</a></li>
                ${user?.isAdmin ? html`<li class="nav-item"><a class="nav-link" href="/admin">Admin</a></li>` : ''}
              </ul>
              ${user ? userMenu(c) : html`<a class="btn btn-primary btn-sm" href="/login">Sign in</a>`}
            </div>
          </div>
        </nav>
        <main class="container py-4">${body}</main>
        <footer class="pc-footer">
          <div class="container py-4">
            <p class="small mb-2">${disclaimer}</p>
            <p class="small mb-0">
              <a href="/tos">Terms</a> &middot; <a href="/privacy-policy">Privacy</a> &middot; Points are fake
              and have no cash value.
            </p>
          </div>
        </footer>
        <script src="${bsJs}" integrity="${bsJsSri}" crossorigin="anonymous"></script>
        ${opts.turnstile ? html`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}
        <script src="/static/app.js?v=${v}"></script>
      </body>
    </html>`
}

function userMenu(c: Ctx) {
  const u = c.get('user')!
  return html`<div class="d-flex align-items-center gap-2">
    <span class="pc-chip" title="Your points">${fmt(u.points)} pts</span>
    <div class="dropdown">
      <button
        class="btn btn-sm pc-avatar-btn dropdown-toggle"
        data-bs-toggle="dropdown"
        aria-expanded="false"
      >
        ${avatar(u.username)} ${u.username}
      </button>
      <ul class="dropdown-menu dropdown-menu-end">
        <li><a class="dropdown-item" href="/me">My bets</a></li>
        <li>
          <form method="post" action="/auth/logout">
            ${csrfField(c)}<button class="dropdown-item">Sign out</button>
          </form>
        </li>
      </ul>
    </div>
  </div>`
}

export function csrfField(c: Ctx) {
  return html`<input type="hidden" name="_csrf" value="${c.get('csrf') || ''}" />`
}

// letter avatar, no images so no third party requests
export function avatar(name: string) {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return html`<span class="pc-avatar pc-av${h % 6}">${(name[0] || '?').toUpperCase()}</span>`
}

export function fmt(n: number) {
  return Math.floor(n).toLocaleString('en-US')
}

export function ago(ms: number) {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  return Math.floor(s / 86400) + 'd ago'
}

export function alert(msg: string, kind = 'danger') {
  return html`<div class="alert alert-${kind}">${msg}</div>`
}

export function errorPage(c: Ctx, status: 400 | 403 | 404 | 429 | 500, msg: string) {
  return c.html(
    page(
      c,
      'Error',
      html`<div class="pc-card p-4">
        <h1 class="h4">${status}</h1>
        <p class="mb-0">${msg}</p>
      </div>`,
    ),
    status,
  )
}

export { html, raw }
