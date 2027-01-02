# NFC One-Tap Encrypted Chat

A private, end-to-end encrypted chat room that opens when you tap an NFC tag.
No app to install, no account for the people you chat with, no subscription.

You publish one small serverless app to **your own free Cloudflare account**,
write a tag link onto an NFC tag, and anyone who taps that tag lands directly
inside your room. Only you need a Cloudflare account, and the node runs under
your own name.

## Deploy in about 5 minutes

The **Deploy to Cloudflare** button makes your own copy of the code in your own
GitHub account automatically, and builds your node from that copy. If you start
from this GitHub repository page instead, fork it first and press the button on
your fork. Never deploy somebody else's repository: you would get a node you do
not control.

1. Click **Deploy to Cloudflare** on the setup page that came with the kit (on
   your fork, if you forked first). Sign in to Cloudflare and to GitHub when
   asked, and click **Authorize**. (Both accounts are free. GitHub only keeps
   your copy of the code, which Cloudflare builds from.)
2. Leave every field as it is and click **Deploy**. There is nothing to type,
   copy or paste — no token, no command.
3. Open your new `workers.dev` address and click **Yes, this is my node**. Do
   this right after deployment, before sharing the address with anyone: until
   you click, whoever opens the address first could claim it. (Deploying with
   `deploy.cmd` instead? It opens your private claim link for you at the end;
   nothing to click or type.)
4. Right after that, click **Set up your node & NFC tags** on the home
   screen (no room needs to exist first) to set your own name, color and
   contact details under **Settings → Node administration**.
5. In the same panel, create an NFC tag and write the link it gives you onto the
   tag — once. The link never has to be rewritten.
6. Download the **Owner backup** (same panel) and keep it somewhere safe. It is
   the way back in from a new phone or browser.

You type nothing and run no commands. If you deploy by hand rather than with the
button, an optional `CLAIM_TOKEN` is still accepted (see MANUAL-EN.md); most
buyers never need it. If you attach your own domain to the node, claim the node
first.

Brand-new Cloudflare account? Cloudflare asks you to pick a free `workers.dev`
name once. Pick anything, then continue.

Full step-by-step instructions and a troubleshooting table:
[MANUAL-EN.md](MANUAL-EN.md) · [中文说明书（含留言提醒配置）](MANUAL-ZH.md).

Want a phone alert whenever someone leaves an offline message? Open
**Settings → Node Admin → Message alerts**, paste an https link from ntfy, Bark
or Discord, and press **Send test notification** — no Cloudflare dashboard
editing needed. See the "Message alerts" chapter in either manual.

Prefer not to use GitHub? A Windows portable deployer (no Node install) is
available: unzip it and double-click `deploy.cmd`.

## Stable tag links

A tag link carries a public tag id and a secret tag key:

```
https://your-node.example/#t=<TAG_ID>&k=<TAG_KEY>
```

The room name and password are **derived in the browser** from the tag key and
a day index that the server supplies, so:

- everyone who taps the tag on the same day lands in the same room;
- the next day is a fresh room, with no rewriting of the tag;
- how many days a room stays open is a per-tag setting (1 = today only,
  0 = never expires);
- the server never sees the tag key, the room name, or the password.

Rotation modes are **fixed** (one room forever), **daily** and **weekly**. The
day index comes from the server rather than the phone's clock, so devices with
skewed clocks still agree on which room is "today".

## How it works

- **Frontend:** framework-free ES modules, built with Vite.
- **Backend:** Cloudflare Workers + Durable Objects, used as a blind relay.
- **Transport:** WebSocket, with end-to-end encryption between clients.
- **Storage:** no message history. Live messages exist only in memory. The only
  data kept is room settings, tag registry entries, branding, abuse reports
  (metadata only), encrypted notes left for later — only the node owner can
  read them; they stay until the owner deletes them or they expire after
  7 days — and encrypted table bottles, kept for at most 72 hours.
- **Claimed once, by one click:** a node deployed with the button is claimed by
  the first person who clicks "Yes, this is my node" on it, and after that only
  the owner can create rooms. Joining a room never claims a node. `deploy.cmd`
  generates a one-time `CLAIM_TOKEN` for you, and a node that was reset needs a
  new one, so a reset never turns it into "first visitor wins".
- **Limits:** 60 connections per address (adjustable from 10 to 250 with the `MAX_CONN_PER_IP` variable, for venues where many phones share one Wi-Fi address), 300 per node, 100 active rooms. Public read endpoints (flow and table bottles) are rate limited too.

The room password is a key-derivation factor and travels only in the URL
fragment (after `#`), so it is never sent to the server. The server sees
encrypted payloads, connection timing and room hashes — never plaintext.

## Security model

- RSA-2048 server identity, generated once and stored in the node's Durable
  Object (stable for the node's lifetime), with a **pinned fingerprint**:
  browsers remember the key they first saw and refuse to connect if it changes.
  After a redeploy that really creates a new identity, the owner re-trusts the
  node from Node administration.
- ECDH key agreement per client, combined with the room password.
- **ChaCha20-Poly1305 (RFC 8439) AEAD** for all messages, with per-message
  nonces and authentication. A forged or tampered packet is dropped, never
  processed.
- Optional `ALLOWED_ROOMS` allow-list, entry webhook (room hash prefix only,
  throttled), and abuse-report webhook.

This is a self-hosted private channel, not an anonymity guarantee. Physical
possession of the tag remains the real access boundary.

## Message in a bottle

Every deployment can throw and pick up bottles, and there is no server behind
it. A bottle is packed into the URL fragment:

```
https://your-node.example/#b=b1.<compressed payload>
```

Browsers never send fragments to servers, so the text never reaches a log —
anyone's log. The "sea" is wherever links are shared: a group chat, a forum, a
Discord channel, a QR code on a poster. A bottle written on one buyer's node
opens unchanged on any other buyer's node, because every deployment runs the
same build.

- open **Settings → Message in a bottle → Write a bottle** to throw one;
- opening somebody's bottle link shows it instantly, no room or login needed;
- **Add a line and throw it back** grows the bottle as it travels;
- bottles you pick up are kept on your device only (20 most recent).

Bottles are **public by design**: the text lives in the link, so anyone holding
the link can read it. The UI says so. Never put secrets in one. There is no
central service to moderate, no account, and no message content on any server.

## Encrypted table bottle

A tag room also has a private-to-the-table note box in
**Settings → Table bottle**. The text is encrypted in the browser with a key
derived from the tag key; the Worker stores only ciphertext for at most 72
hours. Owners can read and delete notes in their own browser because they hold
the tag key — the Worker and Cloudflare cannot. Each table is capped at 50
notes, rate limited per device, and can be paused or disabled. A 6-hour alarm
cleans expired data. There is no server-side keyword filtering: moderation is
the owner's four controls plus opt-in reports.

The owner **can** read notes: open the sticker link in your own browser, enter
that table, and use **Settings → Table bottle → Pick one up**. The plaintext
appears in the owner's browser only — it is never stored on the node. There is
no central moderation inbox in the admin panel; it offers delete, device block,
pause and opt-in reports instead. This is a deliberate decision: the bottle
stays end-to-end encrypted and the node owner (the vendor) never holds readable
content.

## Links and backup

Sticker links are rebuilt from an independent master seed, not from the claim
token. Download the encrypted owner backup from **Settings → Node
administration → Owner backup**; it contains the seed and owner key
encrypted with a passphrase you choose (PBKDF2-SHA-256, 600,000 rounds; older
150,000-round backups still open). To get back in from a new phone or browser,
open the node and tap **Node owner? Restore access** under the login form, then pick
the backup file and enter the passphrase. Alternatively, copy an **owner link**
(Settings → Node Admin → Account and backup → Copy owner link) on a device that is already the owner and open it on the new one.
Losing the seed means rewriting every sticker. Use **Reset link** to invalidate a printed sticker without changing
the table id.

## Buyer admin panel

Owners get a panel in **Settings → Node administration**:

- **Brand** — product name, tagline, footer, accent color, logo, contact
  email, terms and privacy URLs. Applies immediately; no redeploy, no tag
  rewriting.
- **NFC tags** — create, configure rotation/validity/business hours, reset a
  link, disable or delete a tag.
- **Security** — the node's key fingerprint, a "trust this node again" control
  after a legitimate redeploy, and an emergency shut-off that
  disconnects everyone and refuses new connections.
- **Abuse reports** — metadata by default (room hash, time, coarse caller hash),
  and nothing else. The owner can switch on "Let reporters attach the exact text"
(off by default); only then may a reporter choose to attach it.

Policy templates to adapt (do not ship them unchanged) live in
[`docs/ACCEPTABLE-USE.md`](docs/ACCEPTABLE-USE.md) and
[`docs/PRIVACY-POLICY.md`](docs/PRIVACY-POLICY.md).

## Delivery guards (before you publish or ship a version)

Two checks that the product leaves no trace of whoever sells it and does not depend
on them at run time. Neither is part of `npm test` (one needs your own list of names,
the other needs a browser); run both before each release.

```
npm run build
SELLER_STRINGS="name1,name2,old-repo-name" npm run guard:seller -- --git    # or SELLER_STRINGS_FILE=...
npm i --no-save puppeteer-core
npx wrangler dev --port 8787 --local     # another terminal, a throw-away node
BASE_URL=http://localhost:8787 CHROME_PATH=/path/to/chrome npm run guard:egress
```

- `guard:seller` searches `dist/`, `worker/`, `client/`, the README, both manuals,
  `docs/`, the setup page `site/`, `.github/` and the config files for the names you give it (any case; a two-word name
  also in its other spellings), for account-specific `*.workers.dev` addresses, real
  e-mail addresses and GitHub account paths. `--git` also checks commit authors,
  remotes and tags. Keep the list of names outside the repository: a list of the
  seller's names would itself be a trace. `.gitignore` already skips `seller-strings*`.
  The one GitHub path it lets through is the repository you put in `site/config.js`.
- `guard:egress` opens the entry page, a tag link, the owner view and Node Admin in
  a real browser and fails on any request, WebSocket included, that goes anywhere
  other than the node itself. It also fails on an attempt the page's
  Content-Security-Policy blocked. It creates a tag on the node it is pointed at.
- `npm test` includes `test/guard.test.mjs`, which checks that both guards catch what
  they claim and that the Worker has exactly two outbound call sites (the alert and
  abuse-report webhooks).

## Tests

```
npm test
```

Install dependencies first (`npm install`), then run the suites. Thirty-nine
suites run with plain Node, no test framework:

- `test/aead.test.mjs` — RFC 8439 vectors, tamper rejection, and 200 random
  round-trips cross-checked against Node's native `chacha20-poly1305`.
- `test/config.test.mjs` — tag sanitising, day-index boundaries, timezone and
  rollover-hour handling, brand sanitising.
- `test/qr.test.mjs` — QR encoding round-tripped through a real decoder, for
  all versions 1–10.
- `test/bottle.test.mjs` — bottle encoding, tamper rejection, limits and
  cross-node links.
- `test/bottle-ui.test.mjs` — every render path runs without throwing, and
  bottle text never goes through `innerHTML`.
- `test/v42.test.mjs` — link versions, Web NFC overwrite/error classification,
  reset rejection and the grid layout rules.
- `test/nfc-ui.test.mjs` — the settings panel shows only a versioned sticker
  link, the owner credential stays separate, and owners can rebuild every link.
- `test/hardening.test.mjs` — plaintext-report switch, IP hashing, limits,
  security headers, streaming body cap and read-endpoint rate limits.
- `test/theme.test.mjs` — brand color contrast, no hardcoded accent, dark
  token set.
- `test/claim-ui.test.mjs` — the claim modal and its error mapping.
- `test/flow.test.mjs`, `test/flow-worker.test.mjs` — bottles between tables,
  client and Worker side.
- `test/recovery.test.mjs` — owner backup v1/v2, restore on a new device, owner
  link, per-tab flow context.
- `test/router.test.mjs` — drives the real front Worker into a real room: the
  address header is always overwritten from the Cloudflare address, so a
  spoofed header cannot dodge or poison the per-address limits.
- `test/xss.test.mjs` — hostile nicknames, messages, file metadata, avatars and
  backup files render as text; no inline event handlers; `innerHTML` sinks are
  counted so a new one has to be reviewed.
- `test/claim-race.test.mjs` — the claim prompt stays shut while a claim token is
  being redeemed, even if a stale status answer arrives late.
- `test/i18n.test.mjs` — no duplicate keys, the same keys and placeholders in all
  five languages (the same check the release workflow runs).
- `test/files.test.mjs` — file transfer limits: size, count and shape of what a
  member sends, bounded decompression, memory release, a visible failed send,
  and a packet size that fits the relay ceiling in big rooms; the per-room size
  cap, and release of files that are never saved.
- `test/limiter.test.mjs` — the per-connection flood guard: normal chat and the
  heaviest legitimate file transfer pass, a flood is dropped and then cut off.
- `test/polish.test.mjs` — Flow text rules (one line, no links), emoji support,
  accessibility hooks, wording, privacy copy.
- `test/harden412.test.mjs` — secure randomness only (no `Math.random`
  fallback), connection admission reserved before the first `await`, the exact
  validity window, and guards on `--var NAME:value` and the deploy docs.
- `test/harden414.test.mjs` — a rotating tag needs a real, valid period to join
  (checked against the real `ChatRoom`), secure randomness fails closed, the
  flood guard counts real UTF-8 bytes, and the policy documents, spelling and
  `deploy.cmd` line endings stay consistent.
- `test/harden416.test.mjs` — a node deployed with nothing typed is claimed by one
  explicit click (never silently, never by joining a room), a reset node needs a
  new token, and the setup page keeps unique text keys.
- `test/harden415.test.mjs` — the shipped tree carries no personal handle or old
  brand string, one repository name everywhere, the setup page never prints it,
  and the RSA and free-plan wording stay accurate.
- `test/harden413.test.mjs` — wrong claim guesses can never lock the real owner
  out, the per-address connection cap is configurable and bounded, and the
  wording and hint fixes stay in place.
- `test/tagproof.test.mjs` — the tag key check against a real `ChatRoom`: new
  and reset tags demand the proof, older tags still admit the link, the public
  tag endpoint never exposes the stored hash.
- `test/harden419.test.mjs` — the admin quick-start strip, the offline-message length
  warning while typing, and the owner-only https webhook settings.
- `test/alone-behavior.test.mjs` — drives the real room state machine through two
  people entering and one leaving, and takes the composer's actual "alone" branch.
- `test/notify-label.test.mjs` — an alert names the sticker used and follows the
  owner's language, and never carries message plaintext.
- `test/harden422.test.mjs` — Node Admin simplification, short tag links, remembered
  nickname and ntfy header safety.
- `test/harden423.test.mjs` — the offline-message mailbox: owner-only delivery and
  deletion, reading never deletes, "saved" only after the Worker's receipt.
- `test/harden424.test.mjs` — the owner reads notes left in earlier rotation periods.
- `test/harden425.test.mjs` — the doorbell policy: a visitor cannot learn of or reach
  another visitor, decided by the Worker.
- `test/harden426.test.mjs` — webhook hardening: public https only, no redirects, short
  timeouts.
- `test/harden429.test.mjs` — the "I'm the owner" entry on the visitor page.
- `test/harden430.test.mjs` — notes left under an old link version stay readable,
  deletable and purgeable after a reset.
- `test/harden431.test.mjs` — a reset or "Turn off" ends the live visitors, late writes
  are refused, the purge covers every version and says so honestly, the version
  ceiling, history read in slices, and rotation edits.
- `test/harden432.test.mjs` — every multi-key storage delete is batched (at most 128), the
  cleanup alarm always re-arms and gives each prefix its own allowance, the page may connect to
  its own address only, and the setup page checks what `config.js` holds.

## Credits and license

Built on [NodeCrypt](https://github.com/shuaiplus/nodecrypt) by shuaiplus,
ISC license. See [LICENSE](LICENSE) for the full ISC terms. The ISC license
requires the copyright notice to stay in the source and license file; it does
not require the name to appear in the user interface.

### Avatar assets

The optional sample photos in `client/public/avatars/` are AI-generated; they
are not real people or stock-library photos. See
[`client/public/avatars/README.md`](client/public/avatars/README.md) for
provenance notes. The app defaults to generated illustrations, and avatar
settings only affect your own avatar.
