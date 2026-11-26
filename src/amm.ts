// lmsr market maker. q = shares sold per outcome, b = liquidity (bigger b = prices move slower)
// each share pays out 1 point if its outcome wins. users never see any of this, they just see
// "you'd get X points if right"

function lse(q: number[], b: number) {
  let m = -Infinity
  for (const x of q) m = Math.max(m, x / b)
  let s = 0
  for (const x of q) s += Math.exp(x / b - m)
  return { m, s }
}

export function cost(q: number[], b: number) {
  const { m, s } = lse(q, b)
  return b * (m + Math.log(s))
}

export function prices(q: number[], b: number) {
  const { m, s } = lse(q, b)
  return q.map((x) => Math.exp(x / b - m) / s)
}

// shares you get for spending amt points on outcome i. closed form so no binary search
export function sharesFor(q: number[], b: number, i: number, amt: number) {
  if (!(amt > 0)) return 0
  const { m, s } = lse(q, b)
  const ei = Math.exp(q[i] / b - m)
  const qi = b * (m + Math.log(s * Math.expm1(amt / b) + ei))
  return qi - q[i]
}

// points back for selling n shares of outcome i
export function sellValue(q: number[], b: number, i: number, n: number) {
  if (!(n > 0)) return 0
  const after = q.slice()
  after[i] -= n
  return cost(q, b) - cost(after, b)
}

export function pct(p: number) {
  const v = p * 100
  if (v > 0 && v < 1) return '<1%'
  if (v > 99 && v < 100) return '>99%'
  return Math.round(v) + '%'
}
