import type { Context } from 'hono'
import type { App } from './types'

export const day = 86400000

export function b64url(a: Uint8Array) {
  let s = ''
  for (const x of a) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function token(n = 32) {
  const a = new Uint8Array(n)
  crypto.getRandomValues(a)
  return b64url(a)
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

export async function sha256(s: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
}

export async function hmac(key: string, s: string) {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(s)))
}

// uniform int in [0, max), rejection sampling so theres no modulo bias
export function randInt(max: number) {
  const lim = Math.floor(0x100000000 / max) * max
  const a = new Uint32Array(1)
  do crypto.getRandomValues(a)
  while (a[0] >= lim)
  return a[0] % max
}

export function ip(c: Context<App>) {
  return c.req.header('cf-connecting-ip') || 'local'
}

// true = blocked. binding missing (shouldnt happen) means we let it through
export async function limited(rl: RateLimit | undefined, key: string) {
  if (!rl) return false
  const { success } = await rl.limit({ key })
  return !success
}

export function int(v: unknown, min: number, max: number): number | null {
  const s = String(v ?? '').trim()
  if (!/^-?\d{1,12}$/.test(s)) return null
  const n = Number(s)
  return n < min || n > max ? null : n
}

// no remoteip on purpose, its optional and we dont want to send ips anywhere we dont have to
export async function turnstileOk(secret: string, tok: unknown) {
  if (typeof tok !== 'string' || !tok || tok.length > 2048) return false
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret, response: tok }),
  })
  if (!res.ok) return false
  const j = (await res.json()) as { success?: boolean }
  return j.success === true
}
