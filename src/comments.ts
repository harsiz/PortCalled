// comments + likes on bets. every new comment needs a turnstile pass
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { App } from './types'
import { html, csrfField, avatar, ago, errorPage } from './views'
import { cleanComment, badWord, maxComment } from './text'
import { int, limited, ip, turnstileOk } from './util'

type Ctx = Context<App>
type Row = {
  id: number
  userId: number
  username: string
  body: string
  likes: number
  createdAt: number
  mine: number
}

const gap = 20000 // min ms between comments per user, on top of the cf rate limit

export async function extraWords(db: D1Database) {
  const { results } = await db.prepare('SELECT word FROM badWords').all<{ word: string }>()
  return results.map((r) => r.word)
}

export async function commentList(c: Ctx, betId: number) {
  const u = c.get('user')
  const top = c.req.query('sort') === 'top'
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.userId, u.username, c.body, c.likes, c.createdAt,
     EXISTS (SELECT 1 FROM likes l WHERE l.commentId = c.id AND l.userId = ?) AS mine
     FROM comments c JOIN users u ON u.id = c.userId
     WHERE c.betId = ? AND c.deleted = 0 AND u.banned = 0
     ORDER BY ${top ? 'c.likes DESC, c.id DESC' : 'c.id DESC'} LIMIT 100`,
  )
    .bind(u?.id ?? 0, betId)
    .all<Row>()

  const form = !u
    ? html`<p class="small pc-muted"><a href="/login">Sign in</a> to comment.</p>`
    : u.banned
      ? ''
      : html`<form method="post" action="/bets/${betId}/comments" class="mb-3" id="cform">
          ${csrfField(c)}
          <textarea
            class="form-control mb-2"
            name="body"
            rows="3"
            maxlength="${maxComment}"
            required
            placeholder="Say something. Plain text and emojis only."
          ></textarea>
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <div
              class="cf-turnstile"
              data-sitekey="${c.env.TURNSTILE_SITE_KEY}"
              data-theme="dark"
              data-size="flexible"
            ></div>
            <div class="d-flex align-items-center gap-2">
              <span class="small pc-muted" id="ccount">0/${maxComment}</span
              ><button class="btn btn-primary btn-sm">Post</button>
            </div>
          </div>
        </form>`

  const item = (r: Row) =>
    html`<div class="d-flex gap-2 py-2 pc-comment" id="c${r.id}">
      ${avatar(r.username)}
      <div class="flex-grow-1 min-w-0">
        <div class="small">
          <span class="fw-semibold">${r.username}</span>
          <span class="pc-muted">&middot; ${ago(r.createdAt)}</span>
        </div>
        <div class="pc-pre pc-body">${r.body}</div>
        <div class="d-flex gap-2 mt-1">
          ${
            u && u.id !== r.userId
              ? html`<form method="post" action="/comments/${r.id}/like">
                  ${csrfField(c)}<button
                    class="btn btn-text btn-sm px-2 pc-like${r.mine ? ' pc-liked' : ''}"
                    data-like="${r.id}"
                    aria-pressed="${r.mine ? 'true' : 'false'}"
                  >
                    Like <span>${r.likes}</span>
                  </button>
                </form>`
              : html`<span class="small pc-muted px-2 py-1"
                  >${r.likes} ${r.likes === 1 ? 'like' : 'likes'}</span
                >`
          }
          ${
            u?.isAdmin
              ? html`<form method="post" action="/comments/${r.id}/delete">
                  ${csrfField(c)}<button class="btn btn-text btn-sm px-2">Remove</button>
                </form>`
              : ''
          }
        </div>
      </div>
    </div>`

  return html`<div class="pc-card p-3" id="comments">
    <div class="d-flex justify-content-between align-items-center mb-2">
      <h2 class="h6 mb-0">Comments</h2>
      <div class="small">
        <a href="?sort=new#comments" class="${top ? 'pc-muted' : ''}">Newest</a> &middot;
        <a href="?sort=top#comments" class="${top ? '' : 'pc-muted'}">Top</a>
      </div>
    </div>
    ${form} ${results.length ? results.map(item) : html`<p class="small pc-muted mb-0">No comments yet.</p>`}
  </div>`
}

export const comments = new Hono<App>()

comments.post('/bets/:id/comments', async (c) => {
  const u = c.get('user')!
  const id = int(c.req.param('id'), 1, 1e12)
  if (!id) return errorPage(c, 404, 'That bet does not exist.')
  const back = (m: string) => c.redirect(`/bets/${id}?msg=${m}#comments`)
  if (u.banned) return back('banned')
  if (await limited(c.env.RL_COMMENT, 'u' + u.id)) return back('slow')
  const db = c.env.DB
  const f = await c.req.parseBody()
  const res = cleanComment(f.body)
  if ('err' in res) return back(res.err)
  if (badWord(res.text, await extraWords(db))) return back('badword')
  if (!(await turnstileOk(c.env.TURNSTILE_SECRET, f['cf-turnstile-response'], ip(c)))) return back('captcha')
  if (!(await db.prepare('SELECT 1 FROM bets WHERE id = ?').bind(id).first()))
    return errorPage(c, 404, 'That bet does not exist.')
  const t = Date.now()
  const ok = await db
    .prepare(
      'UPDATE users SET lastCommentAt = ? WHERE id = ? AND (lastCommentAt IS NULL OR lastCommentAt <= ?)',
    )
    .bind(t, u.id, t - gap)
    .run()
  if (!ok.meta.changes) return back('slow')
  await db
    .prepare('INSERT INTO comments (betId, userId, body, createdAt) VALUES (?, ?, ?, ?)')
    .bind(id, u.id, res.text, t)
    .run()
  return back('commented')
})

// toggles. js sends x-csrf and gets json back, plain forms get a redirect
comments.post('/comments/:id/like', async (c) => {
  const u = c.get('user')!
  const id = int(c.req.param('id'), 1, 1e12)
  const js = !!c.req.header('x-csrf')
  const cm =
    id &&
    (await c.env.DB.prepare('SELECT betId, userId FROM comments WHERE id = ? AND deleted = 0')
      .bind(id)
      .first<{ betId: number; userId: number }>())
  if (!cm) return js ? c.json({ err: 'gone' }, 404) : errorPage(c, 404, 'That comment is gone.')
  const done = (likes: number, liked: boolean) =>
    js ? c.json({ likes, liked }) : c.redirect(`/bets/${cm.betId}#c${id}`)
  if (u.banned || u.id === cm.userId)
    return js ? c.json({ err: 'nope' }, 403) : c.redirect(`/bets/${cm.betId}#c${id}`)
  if (await limited(c.env.RL_WRITE, 'u' + u.id))
    return js ? c.json({ err: 'slow' }, 429) : c.redirect(`/bets/${cm.betId}?msg=slow`)
  const db = c.env.DB
  const ins = await db
    .prepare('INSERT OR IGNORE INTO likes (commentId, userId) VALUES (?, ?)')
    .bind(id, u.id)
    .run()
  const liked = ins.meta.changes > 0
  if (!liked) await db.prepare('DELETE FROM likes WHERE commentId = ? AND userId = ?').bind(id, u.id).run()
  const row = await db
    .prepare(
      'UPDATE comments SET likes = (SELECT COUNT(*) FROM likes WHERE commentId = ?1) WHERE id = ?1 RETURNING likes',
    )
    .bind(id)
    .first<{ likes: number }>()
  return done(row?.likes ?? 0, liked)
})

comments.post('/comments/:id/delete', async (c) => {
  const u = c.get('user')!
  if (!u.isAdmin) return errorPage(c, 403, 'Admins only.')
  const id = int(c.req.param('id'), 1, 1e12)
  const row =
    id &&
    (await c.env.DB.prepare('UPDATE comments SET deleted = 1 WHERE id = ? RETURNING betId')
      .bind(id)
      .first<{ betId: number }>())
  if (!row) return errorPage(c, 404, 'That comment is gone.')
  return c.redirect(`/bets/${row.betId}#comments`)
})
