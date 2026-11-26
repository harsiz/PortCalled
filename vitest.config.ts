import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations')
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            SITE_URL: 'https://port-called.xyz',
            GITHUB_CLIENT_ID: 'gh-id',
            GITHUB_CLIENT_SECRET: 'gh-secret',
            DISCORD_CLIENT_ID: 'dc-id',
            DISCORD_CLIENT_SECRET: 'dc-secret',
            TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
            SESSION_SECRET: 'test-secret',
            ADMIN_IDS: 'github:1',
            NO_CACHE: '1',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  }
})
