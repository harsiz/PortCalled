import { env, applyD1Migrations } from 'cloudflare:test'

if (env.DB) await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
