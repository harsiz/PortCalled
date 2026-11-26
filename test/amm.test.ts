import { describe, it, expect } from 'vitest'
import { cost, prices, sharesFor, sellValue, pct } from '../src/amm'

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)

describe('prices', () => {
  it('start even', () => {
    expect(prices([0, 0], 1000)).toEqual([0.5, 0.5])
    prices([0, 0, 0, 0], 500).forEach((p) => expect(p).toBeCloseTo(0.25))
  })

  it('always sum to 1, even when lopsided', () => {
    for (const q of [
      [0, 5000],
      [12000, -300, 40],
      [1e6, 0],
    ]) {
      expect(sum(prices(q, 1000))).toBeCloseTo(1, 9)
    }
  })

  it('dont blow up on huge share counts', () => {
    const p = prices([1e7, 0], 100)
    expect(p.every(Number.isFinite)).toBe(true)
    expect(p[0]).toBeCloseTo(1)
  })
})

describe('buying', () => {
  it('costs exactly what you pay', () => {
    const q = [300, 120, 0]
    const s = sharesFor(q, 800, 1, 250)
    const after = q.slice()
    after[1] += s
    expect(cost(after, 800) - cost(q, 800)).toBeCloseTo(250, 6)
  })

  it('gives more shares than points when the price is under 1', () => {
    const s = sharesFor([0, 0], 1000, 0, 100)
    expect(s).toBeGreaterThan(100)
    expect(s).toBeLessThan(200) // 50% price means at most 2x
  })

  it('pushes the price of what you bought up', () => {
    const q = [0, 0]
    const before = prices(q, 1000)[0]
    q[0] += sharesFor(q, 1000, 0, 500)
    expect(prices(q, 1000)[0]).toBeGreaterThan(before)
  })

  it('zero, negative and NaN amounts buy nothing', () => {
    expect(sharesFor([0, 0], 1000, 0, 0)).toBe(0)
    expect(sharesFor([0, 0], 1000, 0, -50)).toBe(0)
    expect(sharesFor([0, 0], 1000, 0, NaN)).toBe(0)
  })

  it('stays finite for a big bet on a thin market', () => {
    const s = sharesFor([0, 0], 50, 0, 10000)
    expect(Number.isFinite(s)).toBe(true)
    expect(s).toBeGreaterThan(10000)
  })

  it('splitting a buy in two gives the same shares (path independent)', () => {
    const one = sharesFor([0, 0], 1000, 0, 400)
    const q = [0, 0]
    const a = sharesFor(q, 1000, 0, 150)
    q[0] += a
    const b2 = sharesFor(q, 1000, 0, 250)
    expect(a + b2).toBeCloseTo(one, 6)
  })
})

describe('selling', () => {
  it('selling right after buying gives your points back', () => {
    const q = [100, 0]
    const s = sharesFor(q, 1000, 0, 300)
    q[0] += s
    expect(sellValue(q, 1000, 0, s)).toBeCloseTo(300, 6)
  })

  it('sells for less after others bet against you', () => {
    const q = [0, 0]
    const s = sharesFor(q, 1000, 0, 300)
    q[0] += s
    q[1] += sharesFor(q, 1000, 1, 2000)
    expect(sellValue(q, 1000, 0, s)).toBeLessThan(300)
  })

  it('selling nothing is worth nothing', () => {
    expect(sellValue([10, 0], 1000, 0, 0)).toBe(0)
  })
})

describe('pct', () => {
  it('formats the edges', () => {
    expect(pct(0.5)).toBe('50%')
    expect(pct(0.004)).toBe('<1%')
    expect(pct(0.996)).toBe('>99%')
    expect(pct(0)).toBe('0%')
    expect(pct(1)).toBe('100%')
  })
})
