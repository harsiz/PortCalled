import { env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanName } from '../src/text'
import { get, post, mkUser } from './helpers'

afterEach(() => vi.restoreAllMocks())

type GhUser = { id: number; login: string; created_at: string }

function fakeGithub(user: GhUser) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith('https://github.com/login/oauth/access_token'))
      return Response.json({ access_token: 'abc' })
    if (url === 'https://api.github.com/user') return Response.json(user)
    return new Response('nope', { status: 500 })
  })
}

async function login(user: GhUser, ipAddr = '1.1.1.1') {
  const start = await get('/auth/github', '', { 'cf-connecting-ip': ipAddr })
  expect(start.status).toBe(302)
  const loc = new URL(start.headers.get('location')!)
  expect(loc.origin + loc.pathname).toBe('https://github.com/login/oauth/authorize')
  const state = loc.searchParams.get('state')!
  const cookie = start.headers.get('set-cookie')!.split(';')[0]
  fakeGithub(user)
  return get(`/auth/github/callback?code=x&state=${state}`, cookie, { 'cf-connecting-ip': ipAddr })
}

const old = '2015-01-01T00:00:00Z'

describe('cleanName', () => {
  it('keeps normal handles', () => {
    expect(cleanName('crab')).toBe('crab')
    expect(cleanName('Some-Dev_99')).toBe('Some-Dev_99')
  })
  it('strips junk and markup', () => {
    expect(cleanName('<script>alert(1)</script>')).toBe('scriptalert1script')
    expect(cleanName("x' OR 1=1 --")).toBe('xOR11')
    expect(cleanName('café')).toBe('cafe')
  })
  it('falls back when nothing usable is left', () => {
    expect(cleanName('')).toBe('player')
    expect(cleanName('!!!')).toBe('player')
    expect(cleanName('a')).toBe('player')
  })
  it('caps length and trims edge punctuation', () => {
    expect(cleanName('a'.repeat(50)).length).toBe(20)
    expect(cleanName('..name..')).toBe('name')
  })
})

describe('oauth', () => {
  it('creates an account and session from github', async () => {
    const res = await login({ id: 1, login: 'crab', created_at: old })
    expect(res.status).toBe(302)
    expect(res.headers.get('set-cookie')).toContain('__Host-pc=')
    const u = await env.DB.prepare("SELECT * FROM users WHERE providerId = '1'").first<any>()
    expect(u.username).toBe('crab')
    expect(u.points).toBe(1000)
    expect(u.isAdmin).toBe(1) // ADMIN_IDS has github:1 in the test config
  })

  it('gives a numbered name when the handle is taken', async () => {
    await mkUser({ name: 'lobster' })
    const res = await login({ id: 222, login: 'LOBSTER', created_at: old }, '2.2.2.2')
    expect(res.status).toBe(302)
    const u = await env.DB.prepare(
      "SELECT username, isAdmin FROM users WHERE providerId = '222'",
    ).first<any>()
    expect(u.username).toMatch(/^LOBSTER_\d{4}$/)
    expect(u.isAdmin).toBe(0)
  })

  it('logging in again reuses the same account', async () => {
    await login({ id: 333, login: 'foo', created_at: old }, '3.3.3.3')
    await login({ id: 333, login: 'foo', created_at: old }, '3.3.3.3')
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE providerId = '333'").first<any>()
    expect(r.n).toBe(1)
  })

  it('rejects brand new provider accounts', async () => {
    const res = await login({ id: 444, login: 'fresh', created_at: new Date().toISOString() }, '4.4.4.4')
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('days old')
  })

  it('caps new accounts per ip per day', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await login({ id: 500 + i, login: 'alt' + i, created_at: old }, '5.5.5.5')
      expect(r.status).toBe(302)
    }
    const r = await login({ id: 599, login: 'alt9', created_at: old }, '5.5.5.5')
    expect(r.status).toBe(403)
  })

  it('rejects a callback with a bad state', async () => {
    const res = await get('/auth/github/callback?code=x&state=nope', 'pc_state=github.other')
    expect(res.status).toBe(400)
  })

  it('banned users cant log in', async () => {
    await env.DB.prepare(
      "INSERT INTO users (provider, providerId, username, banned, createdAt) VALUES ('github', '777', 'badguy', 1, 0)",
    ).run()
    const res = await login({ id: 777, login: 'badguy', created_at: old }, '7.7.7.7')
    expect(res.status).toBe(403)
  })
})

describe('session + csrf', () => {
  it('shows the user in the nav', async () => {
    const u = await mkUser({ name: 'navguy' })
    const body = await (await get('/', u.cookie)).text()
    expect(body).toContain('navguy')
    expect(body).toContain('1,000 pts')
  })

  it('blocks posts without the csrf token', async () => {
    const u = await mkUser()
    expect((await post('/auth/logout', {}, u.cookie)).status).toBe(403)
    expect((await post('/auth/logout', { _csrf: 'wrong' }, u.cookie)).status).toBe(403)
  })

  it('blocks cross origin posts', async () => {
    const u = await mkUser()
    const res = await post('/auth/logout', { _csrf: u.csrf }, u.cookie, { origin: 'https://evil.example' })
    expect(res.status).toBe(403)
  })

  it('logout kills the session', async () => {
    const u = await mkUser({ name: 'leaver' })
    const res = await post('/auth/logout', { _csrf: u.csrf }, u.cookie)
    expect(res.status).toBe(302)
    expect(await (await get('/', u.cookie)).text()).not.toContain('leaver')
  })

  it('ignores a garbage cookie', async () => {
    const res = await get('/', '__Host-pc=' + 'x'.repeat(500))
    expect(res.status).toBe(200)
  })
})

describe('rate limits', () => {
  it('auth routes get throttled per ip', async () => {
    const codes: number[] = []
    for (let i = 0; i < 12; i++)
      codes.push((await get('/auth/discord', '', { 'cf-connecting-ip': '9.9.9.9' })).status)
    expect(codes.slice(0, 10).every((s) => s === 302)).toBe(true)
    expect(codes.at(-1)).toBe(429)
  })
})
