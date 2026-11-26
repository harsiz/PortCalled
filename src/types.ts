export type Env = {
  DB: D1Database
  ASSETS: Fetcher
  SITE_URL: string
  TURNSTILE_SITE_KEY: string
  GA_ID: string
  MIN_ACCOUNT_AGE_DAYS: string
}

export type User = {
  id: number
  username: string
  points: number
  isAdmin: number
  banned: number
  createdAt: number
  lastClaimAt: number | null
}

export type App = {
  Bindings: Env
  Variables: { user: User | null; csrf: string }
}
