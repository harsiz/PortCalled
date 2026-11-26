import { env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { sha256, token } from '../src/util'

export const site = 'https://port-called.xyz'

export function get(path: string, cookie = '', headers: Record<string, string> = {}) {
  return exports.default.fetch(site + path, {
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    redirect: 'manual',
  })
}

export function post(
  path: string,
  form: Record<string, string>,
  cookie = '',
  headers: Record<string, string> = {},
) {
  return exports.default.fetch(site + path, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: site, ...headers },
    body: new URLSearchParams(form),
    redirect: 'manual',
  })
}

let n = 0
export async function mkUser(
  opts: { name?: string; points?: number; admin?: boolean; banned?: boolean } = {},
) {
  n++
  const name = opts.name || `user${n}`
  const u = await env.DB.prepare(
    'INSERT INTO users (provider, providerId, username, points, isAdmin, banned, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
  )
    .bind(
      'github',
      `t${n}-${Math.random()}`,
      name,
      opts.points ?? 1000,
      opts.admin ? 1 : 0,
      opts.banned ? 1 : 0,
      Date.now() - 864e5 * 5,
    )
    .first<{ id: number }>()
  const t = token()
  const csrf = token(24)
  await env.DB.prepare('INSERT INTO sessions (id, userId, csrf, expiresAt) VALUES (?, ?, ?, ?)')
    .bind(await sha256(t), u!.id, csrf, Date.now() + 864e5)
    .run()
  return { id: u!.id, name, cookie: `__Host-pc=${t}`, csrf }
}

export async function points(id: number) {
  return (await env.DB.prepare('SELECT points FROM users WHERE id = ?').bind(id).first<{ points: number }>())!
    .points
}
