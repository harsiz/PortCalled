import { exports } from 'cloudflare:workers'
import { describe, it, expect } from 'vitest'

const get = (p: string) => exports.default.fetch('https://port-called.xyz' + p)

describe('pages', () => {
  it('home renders with the footer disclaimer', async () => {
    const res = await get('/')
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('This is a fan-made site pulling from another fan-made tracker.')
    expect(body).toContain('does NOT host, share links to or distribute any game files')
  })

  it('sets security headers', async () => {
    const res = await get('/')
    const csp = res.headers.get('content-security-policy') || ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('unsafe-inline')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  it('404s nicely', async () => {
    const res = await get('/nope')
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('That page doesn')
  })
})

describe('legal pages', () => {
  it('tos has the disclaimer and says points are fake', async () => {
    const res = await get('/tos')
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('Terms of Service')
    expect(body).toContain('no cash value')
    expect(body.split('This is a fan-made site pulling from another fan-made tracker.').length).toBe(3) // page + footer
  })

  it('privacy policy says no analytics when GA is off', async () => {
    const body = await (await get('/privacy-policy')).text()
    expect(body).toContain('No analytics or tracking scripts.')
    expect(body).not.toContain('googletagmanager')
  })
})

describe('limits', () => {
  it('rejects huge bodies before doing anything', async () => {
    const res = await exports.default.fetch('https://port-called.xyz/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'x=' + 'a'.repeat(20000),
    })
    expect(res.status).toBe(400)
  })
})
