import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { pick, draw } from '../src/giveaways'
import { get, post, mkUser, points } from './helpers'

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('siteverify')) return Response.json({ success: true })
    return new Response('nope', { status: 500 })
  })
})
afterEach(() => vi.restoreAllMocks())

async function mkGiveaway(over: { prize?: number; winners?: number; endsAt?: number } = {}) {
  const r = await env.DB.prepare(
    'INSERT INTO giveaways (title, prize, winners, endsAt, createdAt) VALUES (?, ?, ?, ?, ?) RETURNING id',
  )
    .bind(
      'test giveaway',
      over.prize ?? 500,
      over.winners ?? 2,
      over.endsAt ?? Date.now() + 864e5,
      Date.now(),
    )
    .first<{ id: number }>()
  return r!.id
}

const enter = (u: { cookie: string; csrf: string }, id: number) =>
  post(`/giveaways/${id}/enter`, { _csrf: u.csrf, 'cf-turnstile-response': 'tok' }, u.cookie)
const msg = (r: Response) => new URL(r.headers.get('location')!, 'https://x').searchParams.get('msg')

describe('pick', () => {
  it('picks distinct items and never more than there are', () => {
    const a = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    for (let i = 0; i < 50; i++) {
      const p = pick(a, 4)
      expect(new Set(p).size).toBe(4)
      p.forEach((x) => expect(a).toContain(x))
    }
    expect(pick([1, 2], 5).sort()).toEqual([1, 2])
    expect(pick([], 3)).toEqual([])
  })
  it('is roughly uniform', () => {
    const hits = [0, 0, 0, 0]
    for (let i = 0; i < 4000; i++) hits[pick([0, 1, 2, 3], 1)[0]]++
    hits.forEach((h) => expect(h).toBeGreaterThan(800))
  })
})

describe('entering', () => {
  it('lets you in once', async () => {
    const u = await mkUser()
    const id = await mkGiveaway()
    expect(msg(await enter(u, id))).toBe('entered')
    expect(msg(await enter(u, id))).toBe('gclosed')
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE giveawayId = ?')
      .bind(id)
      .first<any>()
    expect(n.n).toBe(1)
  })

  it('needs the captcha', async () => {
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: false }))
    const u = await mkUser()
    const id = await mkGiveaway()
    expect(msg(await enter(u, id))).toBe('captcha')
  })

  it('blocks brand new accounts', async () => {
    const u = await mkUser()
    await env.DB.prepare('UPDATE users SET createdAt = ? WHERE id = ?').bind(Date.now(), u.id).run()
    const id = await mkGiveaway()
    expect(msg(await enter(u, id))).toBe('young')
  })

  it('refuses after it ends', async () => {
    const u = await mkUser()
    const id = await mkGiveaway({ endsAt: Date.now() - 1000 })
    expect(msg(await enter(u, id))).toBe('gclosed')
  })

  it('shows on the public page', async () => {
    await mkGiveaway()
    expect(await (await get('/giveaways')).text()).toContain('test giveaway')
  })
})

describe('drawing', () => {
  it('pays exactly the winners, once', async () => {
    const id = await mkGiveaway({ prize: 700, winners: 2 })
    const us = [await mkUser(), await mkUser(), await mkUser()]
    for (const u of us) await enter(u, id)
    const won = await draw(env.DB, id)
    expect(won).toHaveLength(2)
    const pts = await Promise.all(us.map((u) => points(u.id)))
    expect(pts.filter((p) => p === 1700)).toHaveLength(2)
    expect(pts.filter((p) => p === 1000)).toHaveLength(1)
    expect(await draw(env.DB, id)).toBeNull()
    const after = await Promise.all(us.map((u) => points(u.id)))
    expect(after).toEqual(pts)
  })

  it('skips banned entrants', async () => {
    const id = await mkGiveaway({ winners: 5 })
    const ok = await mkUser()
    const bad = await mkUser()
    await enter(ok, id)
    await enter(bad, id)
    await env.DB.prepare('UPDATE users SET banned = 1 WHERE id = ?').bind(bad.id).run()
    expect(await draw(env.DB, id)).toEqual([ok.id])
    expect(await points(bad.id)).toBe(1000)
  })

  it('handles nobody entering', async () => {
    const id = await mkGiveaway()
    expect(await draw(env.DB, id)).toEqual([])
  })

  it('admin routes are admin only', async () => {
    const u = await mkUser()
    const id = await mkGiveaway()
    expect((await get('/admin/giveaways', u.cookie)).status).toBe(404)
    expect((await post(`/admin/giveaways/${id}/draw`, { _csrf: u.csrf }, u.cookie)).status).toBe(404)
    const a = await mkUser({ admin: true })
    expect((await get('/admin/giveaways', a.cookie)).status).toBe(200)
    const r = await post(
      '/admin/giveaways',
      { _csrf: a.csrf, title: 'made by admin', prize: '50', winners: '1', ends: '2099-01-01T00:00' },
      a.cookie,
    )
    expect(r.headers.get('location')).toBe('/admin/giveaways?m=gcreated')
    const r2 = await post(`/admin/giveaways/${id}/draw`, { _csrf: a.csrf }, a.cookie)
    expect(r2.headers.get('location')).toBe('/admin/giveaways?m=drawn')
  })
})
