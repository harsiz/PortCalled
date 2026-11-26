import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import { plain, utc } from '../src/admin'
import { get, post, mkUser, points } from './helpers'

const future = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 16)
const loc = (r: Response) => r.headers.get('location')

describe('helpers', () => {
  it('plain strips control and bidi chars', () => {
    expect(plain('hi\u0000‮there', 50)).toBe('hithere')
    expect(plain('a\nb', 50)).toBe('ab')
    expect(plain('a\r\n\n\n\nb', 50, true)).toBe('a\n\nb')
    expect(plain(['x'], 50)).toBe('')
    expect(plain('x'.repeat(99), 10)).toHaveLength(10)
  })
  it('utc parses datetime-local as utc', () => {
    expect(utc('2026-12-31T23:59')).toBe(Date.UTC(2026, 11, 31, 23, 59))
    expect(utc('2026-12-31')).toBeNull()
    expect(utc("2026-12-31T23:59' OR 1=1")).toBeNull()
  })
})

describe('access', () => {
  it('is invisible to normal users and logged out people', async () => {
    const u = await mkUser()
    expect((await get('/admin')).status).toBe(404)
    expect((await get('/admin', u.cookie)).status).toBe(404)
    expect((await get('/admin/users', u.cookie)).status).toBe(404)
    expect((await post('/admin/users/1/points', { _csrf: u.csrf, delta: '999999' }, u.cookie)).status).toBe(
      404,
    )
    expect(await points(u.id)).toBe(1000)
  })
  it('loads for admins', async () => {
    const a = await mkUser({ admin: true })
    for (const p of ['/admin', '/admin/users', '/admin/words'])
      expect((await get(p, a.cookie)).status).toBe(200)
  })
})

describe('bets', () => {
  const mk = (a: { cookie: string; csrf: string }, over: Record<string, string> = {}) =>
    post(
      '/admin/bets',
      {
        _csrf: a.csrf,
        title: 'Admin made bet',
        descr: 'rules',
        outcomes: 'Yes\nNo',
        closes: future,
        b: '1000',
        ...over,
      },
      a.cookie,
    )

  it('creates a bet', async () => {
    const a = await mkUser({ admin: true })
    expect(loc(await mk(a))).toBe('/admin?m=created')
    const b = await env.DB.prepare("SELECT id FROM bets WHERE title = 'Admin made bet'").first<any>()
    const o = await env.DB.prepare('SELECT label FROM outcomes WHERE betId = ? ORDER BY pos')
      .bind(b.id)
      .all<any>()
    expect(o.results.map((x) => x.label)).toEqual(['Yes', 'No'])
  })

  it('validates the form', async () => {
    const a = await mkUser({ admin: true })
    const bads: Record<string, string>[] = [
      { title: 'x' },
      { outcomes: 'Only one' },
      { outcomes: 'Yes\nyes' },
      { outcomes: 'a\nb\nc\nd\ne\nf\ng\nh\ni' },
      { outcomes: 'Yes\n' + 'x'.repeat(41) },
      { closes: '2020-01-01T00:00' },
      { closes: 'tomorrow' },
      { b: '10' },
      { b: 'abc' },
    ]
    for (const bad of bads) expect(loc(await mk(a, bad))).toBe('/admin?m=invalid')
  })

  it('closes, resolves and cancels', async () => {
    const a = await mkUser({ admin: true })
    await mk(a, { title: 'lifecycle bet' })
    const b = await env.DB.prepare("SELECT id FROM bets WHERE title = 'lifecycle bet'").first<any>()
    const o = await env.DB.prepare('SELECT id FROM outcomes WHERE betId = ? ORDER BY pos')
      .bind(b.id)
      .first<any>()
    expect(loc(await post(`/admin/bets/${b.id}/close`, { _csrf: a.csrf }, a.cookie))).toBe(
      '/admin?m=closedbet',
    )
    expect(
      loc(await post(`/admin/bets/${b.id}/resolve`, { _csrf: a.csrf, outcome: String(o.id) }, a.cookie)),
    ).toBe('/admin?m=resolved')
    expect(loc(await post(`/admin/bets/${b.id}/cancel`, { _csrf: a.csrf }, a.cookie))).toBe('/admin?m=nope')
  })
})

describe('users', () => {
  it('adds and removes points, never below zero, and logs it', async () => {
    const a = await mkUser({ admin: true })
    const u = await mkUser({ name: 'pointsguy' })
    await post(
      `/admin/users/${u.id}/points`,
      { _csrf: a.csrf, delta: '500', reason: 'giveaway winner' },
      a.cookie,
    )
    expect(await points(u.id)).toBe(1500)
    await post(`/admin/users/${u.id}/points`, { _csrf: a.csrf, delta: '-99999', reason: '' }, a.cookie)
    expect(await points(u.id)).toBe(0)
    const l = await env.DB.prepare('SELECT delta, reason FROM ledger WHERE userId = ? ORDER BY id')
      .bind(u.id)
      .all<any>()
    expect(l.results).toEqual([
      { delta: 500, reason: 'admin: giveaway winner' },
      { delta: -1500, reason: 'admin: adjustment' },
    ])
  })

  it('banning signs them out and unbanning works', async () => {
    const a = await mkUser({ admin: true })
    const u = await mkUser({ name: 'tobebanned' })
    await post(`/admin/users/${u.id}/ban`, { _csrf: a.csrf }, a.cookie)
    expect(await (await get('/', u.cookie)).text()).not.toContain('tobebanned')
    const r = await env.DB.prepare('SELECT banned FROM users WHERE id = ?').bind(u.id).first<any>()
    expect(r.banned).toBe(1)
    await post(`/admin/users/${u.id}/unban`, { _csrf: a.csrf }, a.cookie)
    expect(
      (await env.DB.prepare('SELECT banned FROM users WHERE id = ?').bind(u.id).first<any>()).banned,
    ).toBe(0)
  })

  it('cant ban another admin', async () => {
    const a = await mkUser({ admin: true })
    const b = await mkUser({ admin: true })
    await post(`/admin/users/${b.id}/ban`, { _csrf: a.csrf }, a.cookie)
    expect(
      (await env.DB.prepare('SELECT banned FROM users WHERE id = ?').bind(b.id).first<any>()).banned,
    ).toBe(0)
    expect((await get('/admin', b.cookie)).status).toBe(200)
  })

  it('search treats wildcards literally and escapes output', async () => {
    const a = await mkUser({ admin: true })
    await mkUser({ name: 'under_score' })
    const body = await (await get('/admin/users?q=' + encodeURIComponent('_'), a.cookie)).text()
    expect(body).toContain('under_score')
    expect(body).not.toContain('pointsguy')
    const x = await (await get('/admin/users?q=' + encodeURIComponent('"><script>'), a.cookie)).text()
    expect(x).not.toContain('"><script>')
  })
})

describe('words', () => {
  it('adds and removes blocked words', async () => {
    const a = await mkUser({ admin: true })
    expect(loc(await post('/admin/words', { _csrf: a.csrf, word: 'Bozo*' }, a.cookie))).toBe(
      '/admin/words?m=word',
    )
    expect(await env.DB.prepare("SELECT 1 AS x FROM badWords WHERE word = 'bozo*'").first()).toBeTruthy()
    expect(loc(await post('/admin/words', { _csrf: a.csrf, word: '*' }, a.cookie))).toBe(
      '/admin/words?m=badword',
    )
    await post('/admin/words/delete', { _csrf: a.csrf, word: 'bozo*' }, a.cookie)
    expect(await env.DB.prepare("SELECT 1 AS x FROM badWords WHERE word = 'bozo*'").first()).toBeNull()
  })
})
