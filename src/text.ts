// anything user typed (or a provider handed us) gets cleaned in here

// usernames: provider handle squashed down to [A-Za-z0-9_.-]
export function cleanName(raw: string) {
  const s = String(raw || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 20)
    .replace(/^[._-]+|[._-]+$/g, '')
  return s.length >= 2 ? s : 'player'
}

// comments: printable ascii, newlines and emoji (plus the joiner/selector/skin tone/flag bits emoji are built from)
const okChars =
  /^(?:[\x20-\x7E\n]|\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|⃣|[\u{E0020}-\u{E007F}])*$/u

export const maxComment = 500

export function cleanComment(raw: unknown): { text: string } | { err: 'empty' | 'badchars' } {
  const s = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!s || [...s].length > maxComment) return { err: 'empty' }
  if (!okChars.test(s)) return { err: 'badchars' }
  return { text: s }
}

// word filter. words ending in * only match a whole word, the rest match anywhere even with spaces/dots/leet
// in between (so "n.i.g" style dodges get caught). base64 so the repo isnt full of slurs in plain text
const builtin = atob(
  'bmlnZyxuaWdnZXIsbmlnZ2EsZmFnZ290LGZhZyosZmFnb3QsdHJhbm55LHRyYW5uaWUscmV0YXJkLGtpa2UqLGNoaW5rKixzcGljKixzcGljayx3ZXRiYWNrLGNvb24qLGdvb2sqLGR5a2UqLGJlYW5lcixyYWdoZWFkLHRvd2VsaGVhZCxwb3JjaG1vbmtleSxqdW5nbGVidW5ueSxzYW5kbmlnZ2VyLGt5cyoscGFraSosZ29sbGl3b2csbmVncm9pZCxzaGVtYWxlLHppcHBlcmhlYWQ=',
).split(',')

const leet: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '9': 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
  '+': 't',
}

function norm(s: string) {
  return s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[0-9@$!|+]/g, (ch) => leet[ch] || '')
    .replace(/[^a-z\s]/g, '')
}

// "abc" -> /a+b+c+/ so stretched letters (niiice) still match
const pat = (w: string) =>
  new RegExp(
    norm(w)
      .replace(/\s/g, '')
      .split('')
      .map((l) => l + '+')
      .join(''),
  )

export function badWord(text: string, extra: string[] = []) {
  const n = norm(text)
  const squashed = n.replace(/\s/g, '')
  const tokens = n.split(/\s+/).filter(Boolean)
  for (const raw of [...builtin, ...extra]) {
    const w = raw.trim().toLowerCase()
    if (!w || !norm(w.replace(/\*$/, ''))) continue
    if (w.endsWith('*')) {
      const re = new RegExp('^' + pat(w.slice(0, -1)).source + '$')
      if (tokens.some((t) => re.test(t))) return true
    } else if (pat(w).test(squashed)) return true
  }
  return false
}
