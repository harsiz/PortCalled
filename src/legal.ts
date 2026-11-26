// /tos and /privacy-policy. if you start storing something new, it has to go in here too
import type { Context } from 'hono'
import type { App } from './types'
import { page, html, disclaimer, type Html } from './views'
import { dailyBonus } from './bets'

const updated = 'November 26, 2026'

function doc(c: Context<App>, title: string, body: Html) {
  return c.html(
    page(
      c,
      title,
      html`<div class="row justify-content-center">
        <article class="col-lg-8 pc-card p-4 pc-legal">
          <h1 class="h3">${title}</h1>
          <p class="pc-muted small">Last updated ${updated}</p>
          ${body}
        </article>
      </div>`,
    ),
  )
}

export function tos(c: Context<App>) {
  return doc(
    c,
    'Terms of Service',
    html`
      <p>
        These terms cover your use of Port Called (port-called.xyz). By signing in or using the site you agree
        to them. If you don't, please don't use the site.
      </p>

      <h2 class="h5">What this site is</h2>
      <p>${disclaimer}</p>
      <p>
        Port Called is a free prediction game about the unofficial GTA VI PC port scene. You bet points on
        questions and win more points if you're right.
      </p>

      <h2 class="h5">Points are fake</h2>
      <ul>
        <li>
          Points have no cash value. They can't be bought, sold, traded, transferred, withdrawn or exchanged
          for money, crypto, items or anything else.
        </li>
        <li>
          Nothing on this site is gambling. You never pay anything, and you never get anything of value.
        </li>
        <li>New accounts start with 1,000 points, and you can claim ${dailyBonus} free points once a day.</li>
        <li>
          Odds and payouts are set automatically by the site. The "You'd get X points if right" number is what
          you get if your pick wins.
        </li>
        <li>We can adjust, reset or remove points at any time, for example to fix a bug or undo cheating.</li>
      </ul>

      <h2 class="h5">Accounts</h2>
      <ul>
        <li>
          You sign in with GitHub or Discord. Your username comes from that account. If the name is taken, we
          add a number to it.
        </li>
        <li>
          One account per person. Alt accounts, bots, scripts and anything that games the points or giveaways
          will get every related account banned.
        </li>
        <li>
          Your GitHub or Discord account has to be old enough to sign up, and your Port Called account has to
          be at least a day old to enter giveaways. This keeps alts out.
        </li>
        <li>You need to meet the minimum age that GitHub or Discord require in your country.</li>
      </ul>

      <h2 class="h5">Comments</h2>
      <ul>
        <li>Comments are plain text and emojis only. Every comment goes through a captcha.</li>
        <li>
          No slurs, hate, harassment, threats, spam, personal info about anyone, or anything illegal. We
          filter some words automatically and remove anything else we don't want here.
        </li>
        <li>No links to, or requests for, game files, keys, executables, cracks or anything pirated.</li>
        <li>
          You keep ownership of what you write, but you let us show it on the site for as long as it's up.
        </li>
      </ul>

      <h2 class="h5">Bets and resolution</h2>
      <p>
        Bets are resolved by the site admin based on the rules written on each bet and public info, including
        fan trackers. The admin's call is final. A bet can be cancelled, in which case everyone gets back the
        points they still had in it.
      </p>

      <h2 class="h5">Giveaways</h2>
      <p>
        Giveaways pay out points only. Winners are picked at random from eligible entries. Banned accounts and
        alts can't win.
      </p>

      <h2 class="h5">No warranty</h2>
      <p>
        The site is provided as is. It can go down, lose data or have bugs. Tracker data comes from third
        party fan sites and may be wrong. We're not liable for anything that happens from using the site, to
        the extent the law allows.
      </p>

      <h2 class="h5">Changes and contact</h2>
      <p>
        We can change these terms or shut the site down at any time. If the terms change in a big way we'll
        say so on the site. Questions go to the
        <a href="https://github.com/harsiz/PortCalled/issues" rel="noopener noreferrer" target="_blank"
          >GitHub issues</a
        >
        page.
      </p>
    `,
  )
}

export function privacy(c: Context<App>) {
  const ga = !!c.env.GA_ID
  return doc(
    c,
    'Privacy Policy',
    html`
      <p>
        Short version: we keep the minimum needed to run accounts, points and comments. No emails, no real
        names, no ads, no selling data.
      </p>

      <h2 class="h5">What we store</h2>
      <ul>
        <li>
          <strong>From GitHub or Discord:</strong> which one you used, your account id and your username. We
          don't ask for your email or any other permission. Discord only gets the "identify" scope, GitHub
          gets no scopes at all. We don't keep the login token after sign in.
        </li>
        <li>
          <strong>Site activity:</strong> your points, bets, comments, likes, giveaway entries and a history
          of point changes, with timestamps.
        </li>
        <li>
          <strong>A session cookie</strong> (<code>__Host-pc</code>) to keep you signed in, for up to 30 days.
          We only store a hash of it. There's also a short lived <code>pc_state</code> cookie during sign in
          to stop login forgery.
        </li>
        <li>
          <strong>A one way hash of your IP address</strong>, only when a new account is created, to limit how
          many accounts one network can make per day. It's salted with a secret and deleted after 2 days. We
          never store your actual IP.
        </li>
      </ul>

      <h2 class="h5">What we don't do</h2>
      <ul>
        <li>No profile pictures, emails, real names, location or device fingerprinting.</li>
        <li>No ads and no selling or sharing your data.</li>
        <li>No request logs. Our hosting is set up to keep only error messages from the site code.</li>
        ${ga ? '' : html`<li>No analytics or tracking scripts.</li>`}
      </ul>

      <h2 class="h5">Other services involved</h2>
      <ul>
        <li>
          <strong>Cloudflare</strong> hosts the site and database, and runs Turnstile, the captcha on comments
          and giveaways. Turnstile checks your browser on Cloudflare's side. See
          <a href="https://www.cloudflare.com/privacypolicy/" rel="noopener noreferrer" target="_blank"
            >Cloudflare's privacy policy</a
          >.
        </li>
        <li>
          <strong>GitHub and Discord</strong> handle sign in. What they collect is covered by their own
          policies.
        </li>
        <li>
          <strong>jsDelivr</strong> serves the CSS framework and font files, so your browser requests those
          from their CDN.
        </li>
        ${
          ga
            ? html`<li>
                <strong>Google Analytics</strong> is used to count visits and see which pages get used. It
                sets cookies and Google processes the data under
                <a href="https://policies.google.com/privacy" rel="noopener noreferrer" target="_blank"
                  >its own policy</a
                >. You can block it with any content blocker and the site still works.
              </li>`
            : ''
        }
        <li>
          Fan tracker data (like PortWatch VI) is fetched by our server on a timer. Your browser never talks
          to those sites unless you click a link.
        </li>
      </ul>

      <h2 class="h5">What's public</h2>
      <p>
        Your username, points (on the leaderboard), comments and giveaway wins are visible to everyone. Your
        bets are only shown to you, though trading moves the public odds.
      </p>

      <h2 class="h5">Deleting your data</h2>
      <p>
        You can sign out any time, which deletes your session. To get your account and everything tied to it
        deleted, open an issue on
        <a href="https://github.com/harsiz/PortCalled/issues" rel="noopener noreferrer" target="_blank"
          >GitHub</a
        >
        with your Port Called username. We'll check it's really you, then remove it.
      </p>

      <h2 class="h5">Changes</h2>
      <p>If we ever store something new, this page gets updated first.</p>
    `,
  )
}
