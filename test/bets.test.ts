import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import { createBet, resolveBet, cancelBet } from '../src/bets'
import { get, post, mkUser, points } from './helpers'

const week = 7 * 864e5

async function mkBet(
  labels = ['Yes', 'No'],
  closesAt = Date.now() + week,
  title = 'Will a build hit 30 fps?',
) {
  const id = await createBet(env.DB, { title, descr: 'rules here', closesAt, b: 1000, labels })
  const { results } = await env.DB.prepare('SELECT id FROM outcomes WHERE betId = ? ORDER BY pos')
    .bind(id)
    .all<{ id: number }>()
  return { id, outs: results.map((r) => r.id) }
}

const buy = (u: { cookie: string; csrf: string }, bet: number, outcome: number, amount: number | string) =>
  post(`/bets/${bet}/buy`, { _csrf: u.csrf, outcome: String(outcome), amount: String(amount) }, u.cookie)

const shares = async (uid: number, oid: number) =>
  (
    await env.DB.prepare('SELECT shares FROM positions WHERE userId = ? AND outcomeId = ?')
      .bind(uid, oid)
      .first<{ shares: number }>()
  )?.shares ?? 0

describe('bet pages', () => {
  it('lists open bets on the home page', async () => {
    await mkBet(['Yes', 'No'], Date.now() + week, 'Home page bet')
    const body = await (await get('/')).text()
    expect(body).toContain('Home page bet')
    expect(body).toContain('50%')
  })

  it('escapes bet titles and outcome labels', async () => {
    const { id } = await mkBet(
      ['<img src=x onerror=alert(1)>', 'No'],
      Date.now() + week,
      '<script>alert(1)</script>',
    )
    const body = await (await get(`/bets/${id}`)).text()
    expect(body).not.toContain('<script>alert(1)</script>')
    expect(body).not.toContain('<img src=x')
    expect(body).toContain('&lt;script&gt;')
  })

  it('404s unknown or junk ids', async () => {
    expect((await get('/bets/999999')).status).toBe(404)
    expect((await get("/bets/1'or'1")).status).toBe(404)
  })

  it('does not echo random msg params', async () => {
    const { id } = await mkBet()
    const body = await (await get(`/bets/${id}?msg=<b>hi</b>`)).text()
    expect(body).not.toContain('<b>hi</b>')
  })
})

describe('buying', () => {
  it('takes points and records the position', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    const res = await buy(u, id, outs[0], 200)
    expect(res.headers.get('location')).toBe(`/bets/${id}?msg=bought`)
    expect(await points(u.id)).toBe(800)
    const s = await shares(u.id, outs[0])
    expect(s).toBeGreaterThan(200)
    const b = await env.DB.prepare('SELECT volume, version FROM bets WHERE id = ?').bind(id).first<any>()
    expect(b.volume).toBe(200)
    expect(b.version).toBe(1)
  })

  it('shows the payout on the bet page afterwards', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    await buy(u, id, outs[1], 100)
    const body = await (await get(`/bets/${id}`, u.cookie)).text()
    expect(body).toContain('Your bets')
    expect(body).toMatch(/Pays \d+ if right/)
  })

  it('refuses more than you have', async () => {
    const u = await mkUser({ points: 50 })
    const { id, outs } = await mkBet()
    const res = await buy(u, id, outs[0], 51)
    expect(res.headers.get('location')).toContain('msg=broke')
    expect(await points(u.id)).toBe(50)
  })

  it('refuses junk amounts', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    for (const a of ['0', '-5', '1.5', 'abc', '99999999', '1e3', '1; DROP TABLE users']) {
      const res = await buy(u, id, outs[0], a)
      expect(res.headers.get('location')).toContain('msg=bad')
    }
    expect(await points(u.id)).toBe(1000)
  })

  it('refuses an outcome from a different bet', async () => {
    const u = await mkUser()
    const a = await mkBet()
    const b = await mkBet()
    const res = await buy(u, a.id, b.outs[0], 10)
    expect(res.headers.get('location')).toContain('msg=bad')
  })

  it('refuses closed bets', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet(['Yes', 'No'], Date.now() - 1000)
    const res = await buy(u, id, outs[0], 10)
    expect(res.headers.get('location')).toContain('msg=closed')
  })

  it('banned users cant bet', async () => {
    const u = await mkUser({ banned: true })
    const { id, outs } = await mkBet()
    const res = await buy(u, id, outs[0], 10)
    expect(res.headers.get('location')).toContain('msg=banned')
    expect(await points(u.id)).toBe(1000)
  })

  it('needs a session', async () => {
    const { id, outs } = await mkBet()
    const res = await post(`/bets/${id}/buy`, { outcome: String(outs[0]), amount: '10' })
    expect(res.status).toBe(403)
  })

  it('the version guard rolls back a stale trade', async () => {
    const u = await mkUser()
    const { id } = await mkBet()
    // what a trade does if someone else traded first: version mismatch -> -1 -> CHECK fails
    await expect(
      env.DB.batch([
        env.DB.prepare('UPDATE users SET points = points - 10 WHERE id = ?').bind(u.id),
        env.DB.prepare(
          'UPDATE bets SET version = CASE WHEN version = 99 THEN version + 1 ELSE -1 END WHERE id = ?',
        ).bind(id),
      ]),
    ).rejects.toThrow(/CHECK/)
    expect(await points(u.id)).toBe(1000)
  })
})

describe('cashing out', () => {
  it('gives points back and clears the position', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    await buy(u, id, outs[0], 300)
    const res = await post(`/bets/${id}/sell`, { _csrf: u.csrf, outcome: String(outs[0]) }, u.cookie)
    expect(res.headers.get('location')).toContain('msg=sold')
    // floor() on the way out means you can lose a point to rounding, never gain one
    const p = await points(u.id)
    expect(p).toBeGreaterThanOrEqual(999)
    expect(p).toBeLessThanOrEqual(1000)
    expect(await shares(u.id, outs[0])).toBeCloseTo(0, 6)
  })

  it('cant sell twice', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    await buy(u, id, outs[0], 300)
    await post(`/bets/${id}/sell`, { _csrf: u.csrf, outcome: String(outs[0]) }, u.cookie)
    const before = await points(u.id)
    const res = await post(`/bets/${id}/sell`, { _csrf: u.csrf, outcome: String(outs[0]) }, u.cookie)
    expect(res.headers.get('location')).toContain('msg=bad')
    expect(await points(u.id)).toBe(before)
  })
})

describe('resolving', () => {
  it('pays the winners one point per share and nobody else', async () => {
    const a = await mkUser()
    const b = await mkUser()
    const { id, outs } = await mkBet()
    await buy(a, id, outs[0], 400)
    await buy(b, id, outs[1], 400)
    const s = await shares(a.id, outs[0])
    expect(await resolveBet(env.DB, id, outs[0])).toBe(true)
    expect(await points(a.id)).toBe(600 + Math.floor(s))
    expect(await points(b.id)).toBe(600)
    const led = await env.DB.prepare('SELECT delta FROM ledger WHERE userId = ? AND reason LIKE ?')
      .bind(a.id, 'won bet%')
      .first<any>()
    expect(led.delta).toBe(Math.floor(s))
  })

  it('never pays out twice', async () => {
    const a = await mkUser()
    const { id, outs } = await mkBet()
    await buy(a, id, outs[0], 100)
    expect(await resolveBet(env.DB, id, outs[0])).toBe(true)
    const p = await points(a.id)
    expect(await resolveBet(env.DB, id, outs[0])).toBe(false)
    expect(await cancelBet(env.DB, id)).toBe(false)
    expect(await points(a.id)).toBe(p)
  })

  it('rejects a winner from another bet', async () => {
    const x = await mkBet()
    const y = await mkBet()
    expect(await resolveBet(env.DB, x.id, y.outs[0])).toBe(false)
    const b = await env.DB.prepare('SELECT status FROM bets WHERE id = ?').bind(x.id).first<any>()
    expect(b.status).toBe('open')
  })

  it('cancelling refunds what people still have in', async () => {
    const a = await mkUser()
    const b = await mkUser()
    const { id, outs } = await mkBet(['A', 'B', 'C'])
    await buy(a, id, outs[0], 100)
    await buy(a, id, outs[2], 50)
    await buy(b, id, outs[1], 300)
    expect(await cancelBet(env.DB, id)).toBe(true)
    expect(await points(a.id)).toBe(1000)
    expect(await points(b.id)).toBe(1000)
  })

  it('trading stops after resolve', async () => {
    const u = await mkUser()
    const { id, outs } = await mkBet()
    await resolveBet(env.DB, id, outs[1])
    const res = await buy(u, id, outs[0], 10)
    expect(res.headers.get('location')).toContain('msg=closed')
    expect(await (await get(`/bets/${id}`)).text()).toContain('Resolved:')
  })
})

describe('daily points', () => {
  it('can only be claimed once a day', async () => {
    const u = await mkUser()
    const r1 = await post('/claim', { _csrf: u.csrf }, u.cookie)
    expect(r1.headers.get('location')).toBe('/me?msg=claimed')
    const r2 = await post('/claim', { _csrf: u.csrf }, u.cookie)
    expect(r2.headers.get('location')).toBe('/me?msg=early')
    expect(await points(u.id)).toBe(1100)
  })

  it('parallel claims still only pay once', async () => {
    const u = await mkUser()
    await Promise.all([1, 2, 3].map(() => post('/claim', { _csrf: u.csrf }, u.cookie)))
    expect(await points(u.id)).toBe(1100)
  })

  it('me page needs login', async () => {
    const res = await get('/me')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login')
  })
})
