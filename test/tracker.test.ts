import { env } from 'cloudflare:test'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { scoreOf, parsePortwatch, merge, refreshTracker } from '../src/tracker'
import { get } from './helpers'

afterEach(() => vi.restoreAllMocks())

const full = {
  loads: 1,
  boots: 1,
  menu: 1,
  world: 1,
  playable: 1,
  story: 1,
  render: 1,
  fps: 60,
  stability: 1,
}

const sample = {
  updated: '2026-11-26T19:14:28.197Z',
  exe: { status: 'released', note: 'some note' },
  efforts: [
    {
      id: 'foo',
      name: 'Foo <b>build</b>',
      tier: 'tracked',
      approach: 'Compatibility layer',
      repo: 'x/foo',
      gta: { ...full, fps: 15, story: 0.5 },
    },
    { id: 'bar', name: 'Bar', tier: 'tracked', gta: { loads: 1, boots: 1, menu: 1 } },
    { id: 'baz', name: 'Baz', tier: 'watchlist', gta: full },
    { name: 'no id', tier: 'tracked' },
  ],
  history: [
    { date: '2026-11-24', leader: 61 },
    { date: '2026-11-25', leader: 83.1 },
  ],
  headlines: [
    {
      title: 'Real news',
      outlet: 'Outlet',
      link: 'https://news.google.com/rss/articles/abc',
      date: '2026-11-26',
    },
    { title: 'Sketchy', outlet: 'x', link: 'https://github.com/someone/gta6-download', date: '' },
    { title: 'Bad scheme', outlet: 'x', link: 'javascript:alert(1)', date: '' },
  ],
}

describe('scoreOf', () => {
  it('maxes at 100 and caps fps at 30', () => {
    expect(scoreOf(full)).toBe(100)
    expect(scoreOf({ ...full, fps: 999 })).toBe(100)
  })
  it('handles missing and junk data', () => {
    expect(scoreOf(undefined)).toBe(0)
    expect(scoreOf('lol')).toBe(0)
    expect(scoreOf({ loads: 'yes', fps: -5, story: 7 })).toBe(15) // story clamps to 1
  })
  it('weights later stages more', () => {
    expect(scoreOf({ loads: 1, boots: 1 })).toBe(10)
    expect(scoreOf({ loads: 1, boots: 1, menu: 1, world: 1, playable: 1 })).toBe(45)
  })
})

describe('parsePortwatch', () => {
  it('keeps only tracked builds with ids', () => {
    const p = parsePortwatch(sample)
    expect(p.builds.map((b) => b.id)).toEqual(['foo', 'bar'])
    expect(p.builds[0].stage).toBe('Playable')
    expect(p.builds[1].stage).toBe('Menu')
    expect(p.builds[0].fps).toBe(15)
  })
  it('drops any headline that isnt a google news link', () => {
    const p = parsePortwatch(sample)
    expect(p.headlines.map((h) => h.title)).toEqual(['Real news'])
  })
  it('never keeps repo links', () => {
    expect(JSON.stringify(parsePortwatch(sample))).not.toContain('github.com')
  })
  it('survives garbage', () => {
    for (const j of [null, 'x', 42, { efforts: 'nope', history: {}, headlines: [null] }]) {
      const p = parsePortwatch(j)
      expect(p.builds).toEqual([])
      expect(p.headlines).toEqual([])
    }
  })
})

describe('merge', () => {
  const src = (score: number, id = 'foo') => ({
    updated: '',
    exe: { status: '', note: '' },
    builds: [{ id, name: id, score, fps: 0, stage: 'Menu', approach: '' }],
    history: [],
    headlines: [],
  })
  it('weights scores by source', () => {
    const m = merge([
      { weight: 3, name: 'a', url: 'https://a', data: src(80) },
      { weight: 1, name: 'b', url: 'https://b', data: src(40) },
    ])!
    expect(m.builds[0].score).toBe(70)
    expect(m.sources[0].name).toBe('a')
  })
  it('keeps builds only one source knows about', () => {
    const m = merge([
      { weight: 1, name: 'a', url: 'https://a', data: src(10, 'x') },
      { weight: 1, name: 'b', url: 'https://b', data: src(90, 'y') },
    ])!
    expect(m.builds.map((b) => b.id)).toEqual(['y', 'x'])
  })
  it('returns null with nothing', () => {
    expect(merge([])).toBeNull()
  })
})

describe('refresh', () => {
  it('stores the board, then keeps it when the source dies', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(sample))
    const b = await refreshTracker(env)
    expect(b!.builds[0].id).toBe('foo')
    expect(spy).toHaveBeenCalledTimes(1)

    spy.mockResolvedValue(new Response('down', { status: 503 }))
    const b2 = await refreshTracker(env)
    expect(b2!.builds[0].id).toBe('foo')

    const body = await (await get('/tracker')).text()
    expect(body).toContain('Foo &lt;b&gt;build&lt;/b&gt;')
    expect(body).not.toContain('Foo <b>build</b>')
    expect(body).not.toContain('github.com')
    expect(body).toContain('Real news')
  })

  it('home page shows the board without fetching', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
    const body = await (await get('/')).text()
    expect(body).toContain('Port board')
    expect(spy).not.toHaveBeenCalled()
  })
})
