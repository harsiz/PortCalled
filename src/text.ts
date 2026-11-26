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
