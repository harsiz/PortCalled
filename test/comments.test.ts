import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanComment, badWord } from '../src/text'
import { createBet } from '../src/bets'
import { get, post, mkUser } from './helpers'

let captcha = true
beforeEach(() => {
  captcha = true
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('turnstile/v0/siteverify')) return Response.json({ success: captcha })
    return new Response('nope', { status: 500 })
  })
})
afterEach(() => vi.restoreAllMocks())

const mkBet = () =>
  createBet(env.DB, {
    title: 'comment bet',
    descr: '',
    closesAt: Date.now() + 864e5,
    b: 1000,
    labels: ['Yes', 'No'],
  })

const say = (u: { cookie: string; csrf: string }, bet: number, body: string, tok = 'tok') =>
  post(`/bets/${bet}/comments`, { _csrf: u.csrf, body, 'cf-turnstile-response': tok }, u.cookie)

const msg = (r: Response) => new URL(r.headers.get('location')!, 'https://x').searchParams.get('msg')

describe('cleanComment', () => {
  it('allows ascii and emoji', () => {
    expect(cleanComment('gg ez 30fps when')).toEqual({ text: 'gg ez 30fps when' })
    expect(cleanComment('lets go 🔥🔥')).toEqual({ text: 'lets go 🔥🔥' })
    expect(cleanComment('👍🏽 👨‍👩‍👧 🇺🇸 1️⃣')).toHaveProperty('text')
  })
  it('blocks other unicode', () => {
    for (const s of ['héllo', 'привет', 'zero​width', 'rtl ‮trick', 'ｆｕｌｌｗｉｄｔｈ', 'tab\there'])
      expect(cleanComment(s)).toEqual({ err: 'badchars' })
  })
  it('trims, squashes blank lines, caps length', () => {
    expect(cleanComment('  a\r\n\r\n\r\n\r\nb  ')).toEqual({ text: 'a\n\nb' })
    expect(cleanComment('   ')).toEqual({ err: 'empty' })
    expect(cleanComment('x'.repeat(501))).toEqual({ err: 'empty' })
    expect(cleanComment('🔥'.repeat(500))).toHaveProperty('text') // counts emoji as one
    expect(cleanComment(undefined)).toEqual({ err: 'empty' })
  })
})

describe('badWord', () => {
  const n = atob('bmlnZ2Vy')
  it('catches the obvious and the dodges', () => {
    expect(badWord(`you ${n}`)).toBe(true)
    expect(badWord(n.toUpperCase())).toBe(true)
    expect(badWord(n.split('').join(' '))).toBe(true)
    expect(badWord(n.split('').join('.'))).toBe(true)
    expect(badWord('n1gg3r')).toBe(true)
    expect(badWord('niiiiigggger')).toBe(true)
  })
  it('short words only match whole words', () => {
    const f = atob('ZmFn')
    expect(badWord(`what a ${f}`)).toBe(true)
    expect(badWord('if a guy said that')).toBe(false)
    expect(badWord('the coonhound and the spice rack')).toBe(false)
  })
  it('leaves normal talk alone', () => {
    for (const s of ['Niger is a country', 'this build is mid', 'gg', 'the scunthorpe problem', 'skibidi 🔥'])
      expect(badWord(s)).toBe(false)
  })
  it('uses admin added words', () => {
    expect(badWord('total bozo move', ['bozo'])).toBe(true)
    expect(badWord('bozos', ['bozo*'])).toBe(false)
    expect(badWord('a bozo', ['bozo*'])).toBe(true)
    expect(badWord('fine', ['', '***', '.+'])).toBe(false) // junk entries do nothing
  })
})

describe('posting', () => {
  it('posts and shows the comment escaped', async () => {
    const u = await mkUser({ name: 'commenter' })
    const id = await mkBet()
    const r = await say(u, id, '<script>alert(1)</script> nice')
    expect(msg(r)).toBe('commented')
    const body = await (await get(`/bets/${id}`)).text()
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; nice')
    expect(body).not.toContain('<script>alert(1)</script>')
  })

  it('needs the captcha', async () => {
    const u = await mkUser()
    const id = await mkBet()
    captcha = false
    expect(msg(await say(u, id, 'hello'))).toBe('captcha')
    expect(msg(await say(u, id, 'hello', ''))).toBe('captcha')
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM comments WHERE betId = ?').bind(id).first<any>()
    expect(n.n).toBe(0)
  })

  it('rejects slurs and bad characters', async () => {
    const u = await mkUser()
    const id = await mkBet()
    expect(msg(await say(u, id, 'ok ' + atob('bmlnZ2E=')))).toBe('badword')
    expect(msg(await say(u, id, 'Ünïcödé'))).toBe('badchars')
  })

  it('admin added words get blocked too', async () => {
    await env.DB.prepare("INSERT INTO badWords (word, addedAt) VALUES ('portcalledsucks', 0)").run()
    const u = await mkUser()
    const id = await mkBet()
    expect(msg(await say(u, id, 'port called sucks'))).toBe('badword')
  })

  it('makes you wait between comments', async () => {
    const u = await mkUser()
    const id = await mkBet()
    expect(msg(await say(u, id, 'one'))).toBe('commented')
    expect(msg(await say(u, id, 'two'))).toBe('slow')
  })

  it('banned and logged out users cant post', async () => {
    const id = await mkBet()
    const b = await mkUser({ banned: true })
    expect(msg(await say(b, id, 'hi'))).toBe('banned')
    expect((await post(`/bets/${id}/comments`, { body: 'hi' })).status).toBe(403)
  })
})

describe('likes', () => {
  async function setup() {
    const a = await mkUser()
    const b = await mkUser()
    const id = await mkBet()
    await say(a, id, 'like me')
    const cm = await env.DB.prepare('SELECT id FROM comments WHERE betId = ?')
      .bind(id)
      .first<{ id: number }>()
    return { a, b, id, cid: cm!.id }
  }
  const like = (u: { cookie: string; csrf: string }, cid: number) =>
    post(`/comments/${cid}/like`, {}, u.cookie, { 'x-csrf': u.csrf })

  it('toggles on and off', async () => {
    const { b, cid } = await setup()
    expect(await (await like(b, cid)).json()).toEqual({ likes: 1, liked: true })
    expect(await (await like(b, cid)).json()).toEqual({ likes: 0, liked: false })
  })

  it('cant like your own comment', async () => {
    const { a, cid } = await setup()
    expect((await like(a, cid)).status).toBe(403)
  })

  it('counts different users', async () => {
    const { b, cid } = await setup()
    const c2 = await mkUser()
    await like(b, cid)
    const r = await like(c2, cid)
    expect(((await r.json()) as any).likes).toBe(2)
  })

  it('needs the csrf header', async () => {
    const { b, cid } = await setup()
    expect((await post(`/comments/${cid}/like`, {}, b.cookie, { 'x-csrf': 'nope' })).status).toBe(403)
  })
})

describe('admin remove', () => {
  it('hides the comment, non admins get 403', async () => {
    const a = await mkUser()
    const admin = await mkUser({ admin: true })
    const id = await mkBet()
    await say(a, id, 'remove me please')
    const cm = await env.DB.prepare('SELECT id FROM comments WHERE betId = ?')
      .bind(id)
      .first<{ id: number }>()
    expect((await post(`/comments/${cm!.id}/delete`, { _csrf: a.csrf }, a.cookie)).status).toBe(403)
    expect((await post(`/comments/${cm!.id}/delete`, { _csrf: admin.csrf }, admin.cookie)).status).toBe(302)
    expect(await (await get(`/bets/${id}`)).text()).not.toContain('remove me please')
  })
})
