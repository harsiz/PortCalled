# PortCalled
You called the port? Lucky you.

Port Called (port-called.xyz) is a small prediction game about the unofficial GTA VI PC port scene. You bet fake points on questions like "will any build hit 30 fps before Dec 31" and win points if you're right. No real money anywhere, points can't be bought or cashed out.

It runs on Cloudflare Workers with D1, Hono for routing and Bootstrap for the UI. Login is GitHub or Discord only. Port progress comes from fan trackers (PortWatch VI for now) on a 3 hour cron.

This is a fan-made site pulling from another fan-made tracker. It's not affiliated with or endorsed by Rockstar Games, Take-Two, Microsoft or other partners, and it doesn't host or link to any game files.

# Running it locally

```
npm install
cp .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

Fill in `.dev.vars` first. You need a GitHub OAuth app and a Discord app with the callback set to `http://localhost:8787/auth/github/callback` and `http://localhost:8787/auth/discord/callback`. Put your own `provider:id` in `ADMIN_IDS` to get the admin panel. The Turnstile secret in the example is Cloudflare's always-pass test key.

`npm test` runs the tests inside the Workers runtime and `npm run check` typechecks.

# Deploying

Create the D1 database, put the id it prints into `wrangler.jsonc`, then run the rest:

```
npx wrangler d1 create portcalled
npm run db:remote
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ADMIN_IDS
npm run deploy
```

Also set `TURNSTILE_SITE_KEY` in `wrangler.jsonc` to your real site key. `GA_ID` is empty by default, which means no analytics at all.

# License

GPL-3.0, see LICENSE.
