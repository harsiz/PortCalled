import { env } from 'cloudflare:test'
import { describe, it, expect } from 'vitest'
import { get, mkUser } from './helpers'

describe('leaderboard', () => {
  it('sorts by points and hides banned users', async () => {
    await mkUser({ name: 'richguy', points: 900000 })
    await mkUser({ name: 'cheater', points: 9000000, banned: true })
    await mkUser({ name: 'midguy', points: 800000 })
    const body = await (await get('/leaderboard')).text()
    expect(body).not.toContain('cheater')
    expect(body.indexOf('richguy')).toBeLessThan(body.indexOf('midguy'))
    expect(body).toContain('900,000')
  })

  it('shows your rank when you are outside the top 100', async () => {
    const stmts = []
    for (let i = 0; i < 101; i++)
      stmts.push(
        env.DB.prepare(
          'INSERT INTO users (provider, providerId, username, points, createdAt) VALUES (?, ?, ?, ?, 0)',
        ).bind('discord', 'lb' + i, 'whale' + i, 500000 + i),
      )
    await env.DB.batch(stmts)
    const u = await mkUser({ name: 'smallfry', points: 5 })
    const body = await (await get('/leaderboard', u.cookie)).text()
    expect(body).toMatch(/You&#39;re #\d+|You're #\d+/)
  })
})
