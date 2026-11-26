export type Env = {
  DB: D1Database
  ASSETS: Fetcher
  RL_AUTH: RateLimit
  RL_WRITE: RateLimit
  RL_POINTS: RateLimit
  RL_COMMENT: RateLimit
  SITE_URL: string
  TURNSTILE_SITE_KEY: string
  GA_ID: string
  MIN_ACCOUNT_AGE_DAYS: string
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  DISCORD_CLIENT_ID: string
  DISCORD_CLIENT_SECRET: string
  TURNSTILE_SECRET: string
  SESSION_SECRET: string
  ADMIN_IDS: string
  NO_CACHE?: string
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
