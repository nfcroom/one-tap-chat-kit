# Changelog

## 4.3.32 (hardening after two more reviews of 4.3.31)

No new feature; the crypto, the NFC data format and the old-tag rules are untouched.

- **Storage deletes are batched.** A Durable Object delete takes at most 128 keys per call
  (documented; a local workerd run with the SQLite backend accepted more, so the effect on
  the platform was not reproduced, but the contract is 128). Only the mailbox purge was
  cutting its lists up; 17 other places deleted a whole list at once. Every delete now goes
  through one function that drops duplicates and empty keys and cuts the list into batches of
  128. The test stores in every suite now refuse more than 128 keys per delete, and a test
  checks that the Worker has no other direct `storage.delete` call.
- **The cleanup alarm cannot end itself.** It always sets the next alarm, whatever happens.
  Each kind of record (prefix) is swept separately, 1000 keys per sweep, and remembers where
  it stopped, so a prefix with a huge backlog cannot keep the others from being cleaned. When
  work is left the next sweep comes in 5 minutes; after a failure it waits the normal 6 hours
  (a fault cannot become a tight loop); one failing prefix does not stop the others.
- **Content-Security-Policy tightened.** `connect-src` no longer allows any `ws:` / `wss:`
  host: the Worker writes `'self' wss://<this host>` into the header of every page (the host
  is written out because older Safari does not let `'self'` cover a same-host WebSocket). The
  `<meta>` copy of the policy in the page is gone, so there is one policy, not two that have
  to agree. **Not checked on real Safari.**
- Setup page: `deployRepo` must look like `owner/repo` and `portableUrl` must be an `https`
  address, otherwise the value is treated as not configured; the brand link is relative (works
  under a sub-path); a switched-off "Windows portable deployer" button now says why.
- The oversize-bytes warning uses the theme's warning colour (readable in dark mode).
- English manual: gender-neutral wording about the owner.
- `deploy.cmd`: refuses to run from a folder whose path contains `!` (with a clear message),
  and sets `NO_COLOR=1` for wrangler. **Not run on a real Windows machine.**

## 4.3.31 (bug fixes after two external reviews of 4.3.30)

Bug fixes only: no new feature, and the crypto, the NFC data format, the Durable Object
classes and the old-tag rules are untouched.

- **"Reset link" and "Turn off" now end the visitors already inside.** Before, a visitor who
  had joined under the old link (or before the tag was switched off) stayed connected and
  could still leave a note in the old room. The Worker now records the link version each
  connection joined under, closes the non-owner connections of that tag when the version
  changes (close code 4412) or the tag is switched off (4405), and refuses a late note from
  any connection whose version or tag state no longer matches. Owner connections stay.
- **"Reset and delete old notes" covers every version**, not the latest ten. Versions the
  Worker has a record of as retired longer ago than a note's lifetime are skipped, and so is
  everything below the oldest such record. Unrecorded versions are probed, up to 200; if that
  bound is hit the answer is `purged: false` and the page says so instead of claiming success.
- **A tag at the version ceiling (1000) refuses "Reset link"** with HTTP 409 `version_limit`
  and changes nothing (before, it silently reused version 1000 and replaced the proof). The
  page says so in five languages.
- The reset route reads the request before it loads the tag.
- **The history of earlier notes is read in slices** with a cursor; the page keeps asking
  (at most six rounds) instead of dropping the rest, and tells apart "too many notes, delete
  some" from "some rooms may not have been checked".
- **Editing a tag's rotation no longer hides old notes.** Changing period, timezone, rollover
  hour or fixed/rotating keeps the replaced setting (up to 5, for a note's lifetime), and the
  history, delete and purge reach the rooms of those settings too.
- Documents: the privacy policy and the site no longer say reading a note removes it
  (true since 4.3.23: the owner deletes it, or it expires); the README suite list and count
  match `npm test`; the English manual uses the real menu names; the duplicate Chinese
  troubleshooting row is gone. Tests scan for the stale wording and reconcile the README list.
- Site: FAQ links without a configured repository no longer open a blank tab; the wizard's
  "Done" returns to step 1; the step counter is announced to screen readers.
- CSS: the two warning colours used by `modern.css` are now defined (light and dark).
- `deploy.cmd`: the node address is read only from a word that starts with `https://` and
  contains `.workers.dev`. **Not run on a real Windows machine.**

## 4.3.30 (notes survive a "Reset link")

Seventh step of product plan V1.5.

- **The problem:** "Reset link" raises the tag's version, and the version is part of the
  room name. Notes visitors had left under the old link stayed on the server (until they
  expired) but in rooms the owner's new link never opens, and the 4.3.24 history only
  looked at the current version. They were silently out of reach.
- **The Worker now lists them for the owner** (owner only, never a visitor): for a fixed
  tag the room of each retired version; for a rotating tag every recent period of each
  retired version, besides the earlier periods of the current one. It looks back at most
  10 versions and 300 rooms per request (it says "more" if that cuts the list), and skips
  a version it saw retired more than a note's lifetime ago. A reset records
  `retired: [{v, at}]` on the tag; a reset made before this release has no record, so that
  version is simply still looked at.
- **Reading them needs no new key material.** A tag's key is derived from the owner's
  master seed, tag id and version, so the owner backup (which carries the seed) already
  holds everything; the plan's open question "does the backup contain the old versions'
  material?" is answered yes. A device with only an owner link has no seed: those notes are
  reported as unreadable and stay on the server, nothing is invented or deleted, and the
  page never creates a new seed just to look.
- **Deleting an old-version note** is the same owner-only, window-bound request as for an
  earlier period, now carrying the version (`v`). A request from a 4.3.24 client (day only)
  still means "this version".
- **Two reset choices in Node Admin:** "Reset link" (old notes stay readable until they
  expire; the confirmation now says so) and "Reset and delete old notes" (the same reset and
  every note under the retired versions deleted, in batches of at most 128 keys, with its own
  confirmation and a message if the clean-up was incomplete).
- **A fixed tag's owner now asks for history too** (once per join); before, only rotating
  tags did. The 4.3.24 test that asserted the opposite was changed accordingly.
- Strings: five new ones, one reworded, all five languages.
- Tests: `test/harden430.test.mjs` (18), added to `npm test`. Eleven protections removed one
  at a time and a test failed each time, except that the two owner-only checks on deletion
  (one in the delete handler, one in the window check) each hide the other and are only
  caught when both are removed, which is deliberate defence in depth.

Not in this release: the 30-day retention option, per-visitor panes for the owner, the
CSP `connect-src` tightening (needs a real Safari check).

## 4.3.29 ("I'm the owner" on the visitor page)

Sixth step of product plan V1.5. Visitor-side only; the Worker is unchanged.

- **The problem:** an owner who taps their own tag with a browser that holds no owner
  credential (new phone, cleared browser) is joined as a visitor. Nothing told them
  why they saw no notes, and the only restore entry was on the login page, which a
  tag link never shows.
- **A small permanent line under the room title in a tag room:** "I'm the owner —
  restore access" (five languages). It opens the existing restore dialog. It appears
  only after the Worker has said this connection is not the owner, so it never flashes
  for the owner and is never on the owner's own devices. Classic (non-tag) rooms have
  none; the login page keeps its own entry.
- **Restore returns to the same room.** A tag link's key is wiped from the address
  bar as soon as it is read, so a plain reload would land on the login page. Just before
  the reload the page keeps the tag link in this tab's `sessionStorage` (not
  `localStorage`), read once, at most 10 minutes, only if it has the exact shape of a
  tag fragment; start-up puts it back only when the page has no fragment of its own.
  The group key is not carried. If storage is blocked the owner simply lands on the
  login page, as before.
- Manuals (EN, ZH): a paragraph for "I tapped my tag on a new phone and see the visitor
  page".
- Tests: `test/harden429.test.mjs` (9), added to `npm test`. Eight protections were
  removed one at a time (read-once, 10-minute limit, owner never sees the line, not
  before the server answers, tab-only storage, resume before the fragment is read,
  header sync, the server-answer flag) and each made a test fail.

Not in this release: the 30-day retention option, per-visitor panes for the owner, the
CSP `connect-src` tightening (needs a real Safari check).

## 4.3.28 (no account name built into the setup page or the workflow)

Fifth step of product plan V1.5 (iron rule 1). No change to what the product does at
run time.

- **`site/config.js` ships empty.** `deployRepo` and `portableUrl` are `''`; you put your
  own public repository there when you publish the setup page. Until then the Deploy
  button is switched off and the page says why (this was already the behaviour for an
  empty value). The page's own wording does not change.
- **FAQ links to the manuals are filled in from `deployRepo`** (written as
  `{{repo}}/blob/main/FILE` in the page, replaced when the page loads, both languages).
  With no repository configured they become inert (`#`) instead of pointing anywhere.
- **The bundle workflow names no repository.** It used to compare against a literal
  `owner/repo` twice. It now runs only where the repository variable
  `PORTABLE_UPSTREAM` equals this repository (and it is not a fork). **One-time setup
  in the repository that owns the base asset:** Settings, Secrets and variables,
  Actions, Variables, new variable `PORTABLE_UPSTREAM` = `<user>/<repo>`. Without it the
  workflow is skipped (shown as "skipped"), which is also what happens in a buyer's copy.
- **`guard:seller` now also scans `site/` and `.github/`.** The only GitHub path it lets
  through there is the repository declared in `site/config.js`; a name on your seller
  list is still reported even if it is the declared one.
- Tests: the old "one repository name" check is replaced by "the name lives only in
  `site/config.js`, empty or consistent with the portable link, and the workflow holds
  none"; five new tests in `test/guard.test.mjs`. Checked by breaking each protection
  (account link back in the page, the fill step bypassed, a literal gate back in the
  workflow, an inconsistent config) and confirming a test fails.

Not in this release: the "I am the owner" entry on the visitor page, the 30-day
retention option, per-visitor panes for the owner, the CSP `connect-src` tightening
(needs a real Safari check).

## 4.3.27 (delivery guards)

Fourth step of product plan V1.5: build-time checks for iron rules 1 and 3. No change
to what the product does at run time.

- **`npm run guard:seller` (N-01).** Searches the build output, Worker, client
  sources, README, both manuals, docs and config for a list of seller names given at
  run time (`SELLER_STRINGS` / `SELLER_STRINGS_FILE`; the list is deliberately not in
  the repository). Also, with no list, reports account-specific `*.workers.dev`
  addresses, real e-mail addresses and GitHub account paths; licence credits of
  bundled libraries and the upstream project are allow-listed by name, anything new is
  reported once. `--git` checks commit authors, committers, remotes and tags.
- **`npm run guard:egress` (N-02).** Opens the entry page, a tag link, the owner view
  and Node Admin in a real Chrome and records every request and WebSocket; only the
  node's own origin is allowed. Attempts that the page's CSP blocked are reported
  too. Checked against injected violations: a `fetch` to an outside host (blocked by
  CSP, reported) and a `wss://` connection to an outside host (**not** blocked by the
  current CSP, reported by the guard).
- **`test/guard.test.mjs` in `npm test`:** the guards' own behaviour, the shipped tree
  passing the generic checks, and a count of the Worker's outbound `fetch()` sites
  (exactly two: alert webhook and abuse-report webhook).
- A one-word seller name matches literally only; a two-word name also matches its other
  spellings. (Ignoring separators for every name made the key-derivation label
  `nfc-room-v4` look like the name `nfcroom`; that label is part of the protocol and
  is not changed.)

Finding, not changed here: the Content-Security-Policy is `connect-src 'self' ws:
wss:`, which lets the page open a WebSocket to any host. The client code only connects
to its own node, and the egress guard proves it, but the policy does not enforce it.
Tightening it to `'self'` is not done because older Safari did not count a same-origin
WebSocket as `'self'`; that needs a check on real Safari first.

Not in this release: the public-repository account/name change (site/config.js,
site/index.html, the portable-bundle workflow still name the current public repository),
the "I am the owner" entry on the visitor page, the 30-day retention option, per-visitor
panes for the owner.

## 4.3.26 (alert address hardening, owner's empty-room line)

- **Alert address: private and internal addresses are refused.** Besides the ones
  already refused (`localhost`, `127.*`, `10.*`, `192.168.*`, `169.254.*`,
  `172.16–31.*`, `[::1]`), the Worker now also refuses `0.0.0.0`, the shared range
  `100.64.0.0/10`, `198.18.0.0/15`, multicast and reserved IPv4, IPv6 unspecified,
  unique-local (`fc00::/7`), link-local (`fe80::/10`), multicast and documentation
  ranges, IPv4 hidden inside IPv6 (`::ffff:127.0.0.1`, NAT64, 6to4), decimal / hex /
  octal spellings of an IPv4 address (`2130706433`, `0x7f.1`), single-label names
  (`intranet`) and names ending in `.local`, `.internal`, `.lan`, `.home`,
  `.home.arpa`, `.localdomain`, `.corp`, `.intranet`, `.private`.
- **A saved address is checked again at send time**, so one saved by an older
  version that would now be refused stops receiving alerts. (The address from the
  `NOTIFY_WEBHOOK_URL` environment variable is the deployer's own and is not
  re-checked.)
- **An alert never follows a redirect and gives up after 5 s**, so an endpoint that
  redirects elsewhere or hangs cannot make the Worker call somewhere the owner did
  not type or wait on it. The test button reports failure promptly in both cases.
- The owner opening an empty room is no longer told that messages "wait for the
  owner" (that line is for visitors); he sees "Nobody else is here right now. When
  a visitor leaves you a note, it shows up here."

Known limits: a public DNS name that resolves to a private address cannot be
detected when the address is saved (Cloudflare Workers cannot reach a buyer's own
network in any case); the abuse-report webhook (`REPORT_WEBHOOK_URL`) is set by the
deployer and is not changed here.

## 4.3.25 (doorbell tags: visitors reach only the owner)

Third gate of product plan V1.5. NFC data, the Worker name, Durable Object
migrations and the crypto protocol are unchanged; no new protocol letters are needed
for the room itself (`policy` rides in the member-list answer; one optional request id
on a visitor's message asks for a receipt).

- **New tag field `policy`: `doorbell` or `shared`.** A tag with no field is
  `shared`, so stickers already sold behave exactly as before. A tag created from
  Node Admin is `doorbell` unless the owner picks otherwise (Node Admin → a tag →
  More settings → "Who visitors can see"). The setting applies at once to people
  already connected.
- **Isolation is done by the Worker, not by the page.** In a doorbell room the
  member list sent to a visitor contains owners only, so a visitor never learns that
  another visitor exists; key exchange and messages from a visitor are relayed only
  to owners, so a modified client that guesses another visitor's connection id gets
  nowhere. The owner sees and can answer everyone. Shared rooms are untouched.
- **Owner reply target.** Replies go to a connection id chosen by the owner: one
  visitor → selected automatically (input shows "Reply to …"); two or more → no
  default, a public send is refused until a name is tapped, never turned into a
  broadcast. A manual choice is kept until that visitor leaves.
- **A message sent as the owner drops offline is not lost.** A doorbell visitor's
  text asks the Worker for a receipt; on "absent" the visitor's browser seals the
  same text as a note (only it can; a live message key dies with the connection).
- **Mailbox rule follows the owner.** In a doorbell room a visitor's note is
  accepted while the owner is offline (other visitors do not count); refused with
  "online" while the owner is online. Shared rooms keep "someone else is here".
- Visitors see a one-line notice that only the owner can read what they write.

Known limits: the owner sees all visitors in one stream, each message labelled with
its sender, not in separate per-visitor panes; pictures and files from a visitor are
live-only, so one sent in the instant the owner drops is not delivered; the "I am the
owner" entry on the visitor page, the 30-day retention option and Webhook hardening
are not in this release.

## 4.3.24 (owner reads notes left on earlier days)

Second gate of product plan V1.5. Rooms, tags, NFC data, the Worker name, Durable
Object migrations and the crypto protocol are unchanged.

- **The owner now gets notes left in earlier rotation periods of the sticker they
  open.** A daily sticker puts each day in its own room, so a note left yesterday
  was stored under yesterday's room and never shown when the owner opened today's.
  The Worker lists the ciphertext stored under each past period of that tag
  (owner connections only); the owner's browser derives each period's key from
  the sticker key and reads it. The Worker never sees a key or a message.
- **The window is the life of a note, not the sticker's validity.** Up to 7 days
  back (7 periods for a daily sticker), at most 60 periods, at most 100 notes per
  request; a tag with `validDays` = 1 still shows the last 7 days of notes, even
  though visitors can no longer join those rooms. A fixed sticker has one room and
  no history.
- Earlier notes carry their date and the same "Delete" button; the delete request
  names the period, is owner-only and refused outside the window. Reading still
  never deletes, and notes that cannot be read are kept and reported.
- A second history request from the same connection within 3 s is refused.

Known limits: only the sticker you opened is searched (not every sticker on the
node); notes left under an older link version (before "Reset link") are not
included; a note's own device does not receive its own note back, as before.

Not in this release: the doorbell tag policy and server-side guest isolation,
owner-offline delivery rule, 30-day retention option, Webhook hardening.

## 4.3.23 (mailbox: owner-only, no read-then-delete, real save receipt)

First gate of product plan V1.5. Rooms, tags, NFC data, the Worker name, Durable
Object migrations and the crypto protocol are unchanged; existing stickers keep
working. Only the offline-note ("mailbox") path changes.

- **Only the node owner receives or deletes notes.** Before, anyone who joined a
  sticker's room was delivered every waiting note and could delete it, so a
  visitor could read (and permanently remove) notes left for the owner. The
  Worker now checks the owner it verified at join, never a client field.
- **Reading no longer deletes.** Notes stay until the owner taps "Delete" next to
  one, or the 7-day expiry. A refresh, a reconnect or a second owner device
  still shows them. The 20-note cap is unchanged; a full box refuses new notes
  without overwriting, tells the visitor, and sends the owner one alert per hour.
- **A note that cannot be decrypted is kept**, not confirmed away.
- **"Left for later" is shown only after the Worker confirms it stored the note.**
  The bubble reads "saving…" first; a refusal, a lost connection or no answer in
  12 s turns it into "not saved" with the reason.
- **Notes are written one at a time** inside the Durable Object, so simultaneous
  notes can no longer push the box past 20.
- Server size limit for a note is now 9000 characters of ciphertext (was 6000), so
  everything the 1000-character client limit allows fits.
- Old pages cached in a browser still work against the new Worker, but they will
  still show "left for later" at once and will not show the Delete button until
  they reload.

Not in this release (next gates of the plan): owner-side reading of notes left on
earlier days, the doorbell tag policy, owner-offline delivery rule, 30-day
retention option, Webhook hardening.

## 4.3.22 (Node Admin simplified, short sticker links, remembered nickname, ntfy fix)

Builds on the deployed 4.3.21-2. Rooms, tags, NFC data, the Worker name, Durable
Object migrations and the crypto protocol are unchanged; existing printed
stickers keep working.

- **Node Admin re-organised around what an owner does.** Order is now: first-run
  guide → **Stickers** → **Message alerts** → **Account and backup** → "More
  options" (brand, security, reports, all folded). The separate "NFC sticker
  link" and "Owner credential" blocks that repeated the sticker list are gone
  from the page (the classic-room link survives only inside a folded
  "Classic room link" block).
- **"Getting started" appears only the first time.** Three check-marked items
  (first sticker, backup, alerts) plus an optional brand item; the card hides
  itself when the three are done or when dismissed, and can be re-opened from
  "More options".
- **Each sticker is one card** with its link, a byte-size badge ("84 bytes · fits
  NTAG213" / "too long … use NTAG215 or the QR code"), **Copy link**, **QR code**
  and **Write to tag**. Name, rotation, hours, reset and delete are folded under
  "More settings". An intro explains that the name is only a label and every
  "Create" makes a new sticker with its own link.
- **Links are short by default.** The drift-bottle group key (`&g=`, 47 bytes)
  is now opt-in (switch under the sticker list). A new link is ~100 bytes on a
  default `*.workers.dev` address (was ~146, which does not fit NTAG213's 144).
  The switch only affects links built from now on.
- **Alert link explained.** The Message alerts card has a 4-step guide (install
  ntfy → subscribe → paste → test) and a **Generate a random topic** button.
- **Account and backup in one card**, stating plainly that there is a single
  admin level: the backup file (owner key + master seed, restores stickers too)
  vs the owner link / credential (owner key only).
- **Panel behaviour.** Clicking OK in a dialog no longer closes the panel behind
  it; Node Admin no longer closes when you tap blank space; opened from the
  unboxing page it is a full page instead of a flyout over an empty room.
- **No master-seed alarm on a brand-new node** (it showed before the first tag).
- **Nickname is remembered on this device.** Renaming, entering through the login
  form and re-tapping a tag reuse it instead of a new `Guest_XXXX`; the login
  form keeps it across the start-up re-render. In photo-avatar mode the
  settings show what other people actually see (a photo never leaves your
  device) and say so.
- **ntfy alerts no longer fail silently.** `Title` is fixed ASCII; the localized
  text is in the body (a Chinese tag name or "—" in a header made `fetch` throw
  and the alert was dropped).
- Missing translations added in 5 languages (backup-before-tag confirm and all
  new strings); new `test/harden422.test.mjs` (15 tests).

## 4.3.21-2 (self join/leave noise fix, password hint alignment, self-hosted ntfy text)

Builds on 4.3.19. Rooms, tags, NFC data, the Worker name, Durable Object
migrations, the crypto protocol and the 8-character offline-mail rule are
unchanged.

- **No more "you left the conversation".** Including ourselves in the online
  member list made the next member-list diff report our own client id as a
  departure, and a username event for ourselves could report a join or clear
  `rd.alone`. `handleClientList`, `handleClientLeft` and `handleClientSecured`
  now ignore self events, with two new behavioural tests and a 390px browser
  regression check.
- **Short-password hint no longer moves the random-password button.** The live
  hint is now a sibling of `.input-group` inside `.pwd-field` instead of a
  child, so the random button stays centred in the password field.
- **Self-hosted ntfy gets plain text.** `isNtfyWebhook` detects `ntfy.sh`,
  hostnames containing `ntfy` and an explicit `?format=ntfy`, sending plain
  text with a `Title` header; both manuals and the notification test were
  updated to match the upstream ntfy server.
- **Clearer dead-mailbox guidance and engineering tidy-up.** A new five-language
  `system.mail_need_pwd_alone` message tells a lone visitor that nobody is in
  the room and the message cannot be delivered; `MAILBOX_MIN_PASSWORD` has a
  single source of truth; `.gitattributes` enforces LF in the git tree while
  keeping `deploy.cmd` pure CRLF.

## 4.3.19 (offline-message data-loss fix, P0 tag proof binding, named localized alerts, Node Admin alerts)

Builds on 4.3.18. Rooms, tags, NFC data, the Worker name, Durable Object
migrations and the crypto protocol are unchanged. The 8-character offline-mail
security rule is intentionally kept.

- **Fixed an offline-message regression.** Including ourselves in the online
  member list left `rd.alone` false after the last peer left, so a reply was
  silently sent live into an empty room instead of being stored for later.
  `handleClientLeft` now excludes our own client id from the check, with a
  behavioural test that drives two people entering and one leaving through the
  real room state machine and the composer's routing branch.
- **Closed the P0 tag-proof bypass.** A joiner who knew a protected tag's room
  hash could omit the tag id `t` and skip the key-possession proof. The Worker
  now resolves the room hash back to any protected or disabled tag (via an O(1)
  `rh:` index plus a 60-period bounded backstop) and refuses such joins with
  `4403 tag_proof` / `4405 tag_disabled`; classic rooms and legacy tags are
  unaffected.
- **Alerts configured in Node Admin, no Cloudflare dashboard needed.** Owners
  paste an https webhook link (ntfy, Bark, Discord, Slack, self-hosted ntfy)
  into **Settings → Node Admin → Message alerts** and press **Send test
  notification**. The server verifies the owner secret on every request and
  accepts only public https URLs. Alerts never contain a password or message
  plaintext. Notifications carry `content`, `text`, `body`, `message` and
  `title` together; `ntfy.sh` gets plain text with a `Title` header.
  Offline-message alerts have a 1-minute cooldown (was 10 minutes); tap-entry
  alerts keep 10 minutes. `NOTIFY_WEBHOOK_URL` remains a fallback.
- **Alerts identify the sticker and follow the owner's language.** Tags can be
  named on creation (8 preset chips) or edited later; leaving the name blank
  auto-numbers the sticker (`Sticker 1`, `贴纸1`, …). Saving an alert link also
  stores the interface language, so mailbox, tap and test notifications use
  localized wording and quotes (`Luggage — Someone left a message`,
  `「行李箱」有人给你留了离线留言`). Legacy placeholder tags still fall back to
  the hash prefix. All five languages state in the admin panel that alerts
  contain only the tag name, never message text (end-to-end encrypted). Both
  manuals clarify that the link stays on your node while notification text goes
  to the chosen alert service.
- **Visitor/owner split for short-password guidance.** In all five languages,
  visitors are told to type in chat rather than switch to a new password (which
  would open a different room the owner never reads); owners are told to
  recreate the room with 8+ characters and rewrite the sticker. The login /
  create-room form shows a live one-line warning under 8 characters, and the
  password placeholder no longer says "At least 1 character".
- **Node Admin layout fixes and online members.** The "Start here" strip is
  now genuinely the first block in the owner tab; the `<ol>` numbering is no
  longer duplicated; the "More options" title is inside `<summary>`; online
  members now include yourself, labelled "(me)", with no double counting.
- **Packaging, deployer and documentation.** Source kit top-level folder
  restored to `nfc-tap-chat/`; `deploy.cmd` supports `CLOUDFLARE_ACCOUNT_ID` /
  `account-id.txt` for multi-account Cloudflare logins; `site/config.js`
  documents the "Release first, then point portableUrl" rule. MANUAL-EN gained
  a full "Message alerts" chapter; a complete Chinese manual (`MANUAL-ZH.md`)
  was added; the setup guide links to both.

## 4.3.18 (claim panel button works; clearer node admin)

Builds on 4.3.17. Rooms, tags, NFC data, the Worker name, Durable Object
migrations and the crypto protocol are unchanged.

- **Fixed: "Set up your node & NFC tags" button did nothing on a fresh node.**
  The button sits on the login screen, outside the settings sidebar. Its click
  bubbled to the global "click outside closes the sidebar" handler in ui.js,
  which closed the panel on the very same click — the buyer saw no reaction.
  The button now stops propagation, so the admin panel stays open. Reproduced
  and verified in a real browser at phone width.
- **Node administration is easier to scan.** A three-step "Start here" strip
  (set your brand → create a tag → download your owner backup) leads the pane;
  the low-frequency Security and Abuse reports blocks are folded into a
  "More options" section. All five languages updated together.

## 4.3.17 (claim by one click, reset needs a token, click-only setup)

Builds on 4.3.16. Rooms, tags, NFC data, the Worker name, Durable Object
migrations and the crypto protocol are unchanged.

- **A node deployed with the button is claimed by one click, not silently.** The
  first open shows "Is this your node?" with a single button. Merely opening the
  address (a crawler, a link preview) no longer claims it. Nothing is typed.
- **Joining a room never claims a node.** In the no-token case only the claim
  button claims; a script that only speaks the chat protocol cannot.
- **A reset node needs a new token.** Changing `RESET_OWNER` without a new
  `CLAIM_TOKEN` leaves the node closed instead of "first visitor wins". The
  recovery steps are back to "set both".
- **`deploy.cmd` generates its own token again.** The Windows deployer was
  already zero-input; 4.3.16 had removed the token for no gain in convenience.
- **Honest wording.** The "random address" guard is gone from the README, the
  manual, the setup page, `wrangler.toml` and the code comments. The address is
  not secret: you pick its `workers.dev` name, and a node on your own domain
  is listed in public certificate logs. The docs now say: open it right after
  deploying, click once, and claim before attaching your own domain.
- **Fixed (setup page):** two list items shared the key `s4_li4`, so the
  "messages are live only, no history" line never showed and the emergency
  shut-off line appeared twice. A test now rejects duplicate keys.
- **Fixed:** a successful claim is no longer counted as a failed attempt; the
  stale header comment in the Worker is corrected.
- Tests: `harden416` covers the rules above on the real `ChatRoom`.

## 4.3.16 (zero-input setup: no commands, no token, just Next)

A buyer-facing setup change only. Nothing about rooms, tags, NFC data, the
Worker name, Durable Object migrations or the crypto protocol changed. A
`CLAIM_TOKEN` is still honoured, so existing nodes and operators who want a
named claimant are unaffected.

- **No values to type during deployment.** The Deploy-to-Cloudflare wizard no
  longer asks for a `CLAIM_TOKEN`; the binding is removed from `package.json`
  and `.dev.vars.example` is now information only. The first person to open a
  freshly deployed node becomes its owner automatically, once and for all.
- **Automatic one-shot claim.** With no token configured the node mints a
  random owner secret on first join or on `POST /api/claim` with an empty body.
  The claim is serialized and one-shot: after it succeeds every later caller is
  refused with `already_claimed`. The random workers.dev address is the guard
  during the first-open window.
- **Setup page is a click-through wizard.** One step per screen with Next / Back
  and a progress indicator. The token generator, the token paste box and the
  `npm run build` / `npx wrangler deploy` command blocks are gone. Both setup
  languages updated together, and step 1 no longer says "generate a claim key".
- **The Windows portable deployer is zero-input too.** `deploy.cmd` no longer
  generates or passes `CLAIM_TOKEN`, no longer writes `claim-token.txt` or
  `claim-link.txt`, and opens the node address at the end so the first open
  claims it automatically. The README, manual, troubleshooting and recovery
  notes now describe the same flow; `CLAIM_TOKEN` remains as an optional
  named-person path and for taking back an existing node.

## 4.3.15 (publisher-neutral tree, two wording fixes)

- **No personal or old-brand strings left in the shipped tree.** The deploy
  repository, the workflow's upstream and fork gates, the portable download
  link and the changelog all use the new neutral repository. A test now fails
  if a personal handle or an old brand string appears anywhere in the source,
  docs, CI or `dist/`. The NodeCrypt ISC notice is kept as is.
- **The setup page no longer prints the repository name.** The note under the
  Deploy button only says it creates your own copy in your own GitHub account.
- **README: server identity.** The RSA key is generated once and stored in the
  node's Durable Object; it is not rotated in memory. The text now says so, and
  a test checks the worker really persists it.
- **Setup page: free-plan wording.** "No monthly bill" / "零月费" is replaced by
  "runs on Cloudflare's free plan within its usage limits".
- No change to rooms, tags, encryption, Worker name or Durable Object migrations.

## 4.3.14 (valid periods only, fail-closed randomness, consistent policies)

Built on 4.3.13 after three more audits, each point checked against the code (the date-index case reproduced in a script, the CSS items measured in a browser). No new features; NFC data, Worker name, Durable Object migrations and the crypto protocol are unchanged.

- **Rotating tags need a real period.** A daily or weekly tag accepted a join with no day at all, which mapped to an undated room that ignored rotation and the validity window; with "never expires" it also accepted negative or fractional days. Now only a whole, non-negative day that is not in the future and not past the validity window is accepted. Fixed tags are unchanged. Exploiting it needed the tag key and a modified client, and chat content was never exposed, but a saved link could outlive its window.
- **Randomness fails closed.** `randomId` no longer returns a null the callers could paper over; the report, bottle and flow ids lost their fixed `x` fallback, and the claim and owner-secret paths can no longer continue with an empty secret. On failure the request returns a server error.
- **The flood guard counts bytes.** It used `String.length`, which under-counts CJK text about three times and emoji about twice. It now counts the real UTF-8 size.
- **Policy documents agree.** `ACCEPTABLE-USE.md` said a report never contains message content; it now describes the owner-controlled exception exactly as the privacy policy does. The privacy policy lists the short-lived rate-limit counters (coarse address hash, at most a day) and spells out what each webhook receives.
- **Small visual fixes.** The note under the hero button was too dim on the dark hero (3.8:1, my own 4.3.13 addition) and is now light; the scrollbar thumb is neutral instead of light grey in dark mode; the selected settings tab is raised, not sunken, in dark mode; long titles keep clear of the corner buttons.
- **Docs and site.** One (US) spelling across the documents; the site says plainly that messages are live only; `deploy.cmd` tells you to ignore the claim page if you have already claimed.
- **Checked and left alone:** the site config values (unchanged since 4.3.8; the Deploy button needs the repository), CSP `ws:`, the CSS layers and order, `div role=button` (keyboard works), the avatar README date (it is in the past), the claim-token reuse and address parsing in `deploy.cmd`.
- **Delivery note:** source drops are now named `one-tap-chat-source-v<version>.zip`, so they cannot be mistaken for the `nfc-tap-chat-v<version>.zip` portable deployer that CI builds.

## 4.3.13 (claim lock, venue cap, small fixes)

A small release after two more audits, each point checked against the code (and, for the layout claim, measured at 360 and 320 px). No new features; nothing about NFC data, the Worker name, Durable Object migrations or the crypto protocol changed.

- **A stranger can no longer block the first claim.** Failed guesses were counted per address and for the whole node; after 40 failures in 10 minutes even the correct token was refused. The correct token is now accepted regardless of the counters; wrong guesses are still slowed and counted.
- **Per-address connection cap is configurable.** `MAX_CONN_PER_IP` (default 60, range 10 to 250) for venues where many phones share one Wi-Fi address. The node total stays 300.
- **Older tags are easy to spot.** The tag list says how many older tags still lack the key check; the opening-hours fields now state that times use a fixed offset and do not follow daylight saving.
- **Owner on the phone.** The manual and the end of `deploy.cmd` explain how to move the owner role from the computer to the phone before writing tags.
- **Website:** the Chinese copy says 标签 throughout (and the app button matches), the hero button explains why it is switched off when no repository is configured, a contact address is linked only if it is a plain email address.
- **Docs:** the manual describes `MAX_CONN_PER_IP`.
- **Checked and left alone:** the mobile CSS order (no overlap at 360 or 320 px; moving `phone.css` last would let its fixed white backgrounds override dark mode), keyboard use of the join and send controls (already works), the avatar README date (valid), CSP `ws:`, the reuse of `claim-token.txt` on a re-run (intended), `deploy.cmd` address parsing (works with current Wrangler; not changed without a Windows run).

## 4.3.12 (tag key check, fail-closed randomness, real deploy fixes)

Built on 4.3.11 after two more audits, each point checked against the code and in a browser. Nothing about the NFC data layout, the Worker name, the Durable Object migrations or the crypto protocol changed; every old, active and unactivated tag keeps working.

- **Tag key check.** A tag's room is hashed from its id, but the 48-bit id alone should not be enough to take a seat. Tags created or reset in this version carry a proof derived from the key in the link (HKDF-SHA256); the node stores only its SHA-256 and the joiner presents the proof. Knowing the domain and a tag id is no longer enough. **Older tags are deliberately not changed automatically**: the node cannot confirm that the key printed on a sticker equals the one it would compute, and a mismatch would lock out a legitimate sticker. They get the check when you press **Reset link** and rewrite the sticker. The admin panel shows "key check on" or "older tag". A browser that still runs the old script from its cache must reload to join a protected tag.
- **Bug fixed: links after "Reset link" were refused.** The link version never reached the join request, so every version-2 or later link ended on the login page. It is forwarded now (found while wiring the key check; reproduced and fixed in a browser).
- **Bug fixed: `deploy.cmd` and the manual set the claim token wrongly.** Wrangler's `--var` takes `NAME:value`; `NAME=value` creates a variable literally named `NAME=value`, so a node deployed that way could not be claimed. Fixed in `deploy.cmd` and the manual; the macOS/Linux command now generates and prints a token too; a test fails on the old form.
- **No weak randomness.** If the device has no secure random generator, encryption refuses to run instead of falling back to `Math.random`.
- **Connection admission is atomic.** The per-address and total connection limits are reserved in the same step they are checked, so a burst of simultaneous connects cannot slip past the cap.
- **Validity window rounds up.** With rotation shorter than a day, "days a room stays open" counts days and is rounded up, never stricter than before. My 4.3.11 manual line ("1 = the current period") was wrong for sub-daily rotations and is corrected.
- **Mobile composer.** A long draft no longer hides the last message on a phone: the chat area follows the composer height.
- **Dark mode brand colours.** Very dark brand colours are lifted to a readable contrast on dark surfaces; light mode is unchanged.
- **Accessibility.** Duplicate SVG ids removed and decorative icons hidden from screen readers; icon-only buttons get an accessible name; the hidden face of the info card is inert (no tab stops on invisible buttons) and focus follows the flip; two borders use the separator token; the website's language button names the target language and the disabled download link is not focusable.
- **Docs.** Reports: metadata by default, text only if the owner switches on "Let reporters attach the exact text". The file cap is described by room size. The Deploy button path no longer says "fork first" when the button already makes your copy. Older tags, the key check and the offline-note "at least once" delivery are explained. The Chinese site copy matches the English on reports.
- **Not changed, on purpose:** trust-on-first-use for the server key (the signing layer sits inside TLS, a hostile server could ship hostile script anyway); the CSP; the visual redesign suggestions; the 8-layer CSS refactor.

## 4.3.11 (flood guard, honest limits, readable buttons)

Built on 4.3.10 after two more audits. No new features. Nothing about NFC data, the Worker name, the Durable Object migrations or the crypto protocol changed; every existing tag keeps working.

- **Per-connection flood guard.** The Worker now limits messages and bytes per WebSocket (generous token buckets: a burst of 200 messages / 96 MB, refilled at 100 per second / 48 MB per second). The heaviest legitimate file transfer is far below that; a script that floods is dropped first and disconnected only if it keeps going. Covered by `test/limiter.test.mjs`.
- **Privacy wording matches what the node does.** "Complete anonymity / no personal information collected" is replaced, in all five languages, by "no account required — no registration or personal profile; network addresses may be processed temporarily for security and rate limiting". The "zero history" text now mentions the one exception: an encrypted note left for the next person, kept up to 7 days and deleted once read.
- **Release workflow runs `npm test`** before building.
- **File limits follow the room.** Every recipient gets a separately encrypted copy, so an upload costs about 2.4 × size × people. The per-transfer cap is now 25 MB for 1–2 recipients and shrinks with the room so the total stays near 120 MB (about 10 MB with 5 recipients, 3.5 MB with 14). The refusal message states the room's limit.
- **File sending is more honest.** A failed `file_start` stops the transfer instead of sending volumes into the void; a "Preparing file…" notice shows while a large file is compressed; compress/save errors and the Sending/Receiving labels are translated. A failed save leaves the file downloadable so you can retry.
- **Unsaved files are released.** A finished file nobody saves is dropped from memory after 30 minutes and its card says **No longer available**, so it no longer sits against the 120 MB retained cap.
- **Flow bottles are one line, no links.** Line breaks become spaces; text containing `http://`, `https://`, `www.` or a bare link-like address is refused with a notice.
- **Readable buttons on any brand colour.** Six more controls hard-coded white text on the accent colour (Flow send, settings primary buttons, display-name button, the unread counters, the download button, among others); with a light brand colour such as yellow the text was unreadable. All accent-filled controls now use the computed on-accent colour, and a test fails if one is added with literal white.
- **Dark mode badges.** The on/off badges and warning text used light-only pastel colours in dark mode. They now have a dark set; solid red buttons keep a fixed red so white text stays readable.
- **Accessibility.** The message box is a labelled multi-line textbox; the file dialog has dialog semantics, closes on Esc and returns focus; the website's dismiss button is translated.
- **Wording.** The Chinese interface says **节点所有者** (node owner) instead of 车主, including backup, restore and report text; the site eyebrow is brand-neutral.
- **Small fixes.** Emoji newer than Unicode 16 are removed from the picker (older phones drew empty boxes); deleting the last character no longer leaves a stray line break that hid the placeholder.
- **Docs.** README lists the 72-hour table bottles in the storage summary; terms (owner backup, owner key, owner link) are the same in README, manual and UI; the manual says the day boundary and opening hours use a fixed UTC offset with no daylight-saving adjustment, that "days a room stays open" counts rotation periods, and to delete the old `claim-token.txt` before a RESET_OWNER re-claim.

## 4.3.10 (release path green, bounded file transfer, failures you can see)

Built on 4.3.9 after four more audits. The release workflow, asset naming, and the claim-race test come from the line already published on GitHub; everything else stays from 4.3.9. Nothing about NFC data, the Worker name or the Durable Object migrations changed; every existing tag keeps working.

- **Release path fixed.** `admin.seed_missing` was defined twice in every language (since 4.3.8), which made the workflow's i18n check exit with an error. The older copies are gone. New `test/i18n.test.mjs` runs the workflow's own parsing locally (no duplicates, the same keys and placeholders in all five languages), and it fails on 4.3.9.
- **Release assets named from the version**, as on the published line: `nfc-tap-chat-v<version>.zip` and `one-tap-chat-v<version>.zip`, derived from `package.json`; `site/config.js` points at the versioned asset. The workflow keeps the package-lock checks from 4.3.9.
- **Received files are bounded.** One transfer holds at most 25 MB and 100 files. Announced sizes, hashes, counts and the file list are validated; each volume must be a plain base64 string within the size limit, repeated volumes are ignored, at most four files are received at once, and the memory held for unsaved files is capped. A transfer that stalls for five minutes is dropped and its card says **Incomplete**.
- **Decompression is bounded by the real output.** The announced size is not trusted: the data is inflated in small slices and stopped the moment it exceeds the announced size, and a result that differs from it is refused. Archive entries are bounds-checked and saved under a cleaned file name.
- **Memory is released.** After a successful save the volumes are freed and the card says **Saved**.
- **Files work with more than one other person.** Every volume is encrypted once per recipient, so one 256 KB volume became a packet of about 0.6 MiB for each person in the room. With two or more others that passed 1 MiB, the limit older Cloudflare runtimes (and local `wrangler dev`) put on one WebSocket message: the connection was closed and the file never arrived. (Cloudflare raised the limit to 32 MiB in late 2025; the node's own ceiling is 8 MiB.) The volume size now follows the room size so a packet stays under 1 MiB (up to about 50 others; beyond that it stays under the node's 8 MiB), and sending pauses while the socket queue is long.
- **Failures are visible.** A message, picture or file that could not be sent is no longer shown as sent: text and pictures stay in the box with a notice, a file stops and its card says **Failed**. Reading bottles or tables no longer treats "too many requests" as "nothing here"; it says to wait.
- **Files go to the right room.** The sender's card is recorded in the room the file is going to, even if the person switched rooms during the upload, and a file arriving for a room that is not on screen is still collected instead of being dropped.
- **Claim race.** The claim prompt also stays shut while a claim token is being redeemed and re-checks after the status answer arrives (`test/claim-race.test.mjs`).
- **Help text.** The English and Chinese security blurb said AES-256; the app uses ChaCha20-Poly1305. The text now matches the other languages and no longer names an algorithm.
- `site/index.html`: the dismiss button no longer uses an inline `onclick`.

Not changed on purpose: `deploy.cmd` (needs a run on real Windows first), the `ws:`/`wss:` source in the CSP, and the layered CSS.

## 4.3.9 (audit fixes: read limits by real address, file transfer, mobile and dark-mode polish, XSS review)

Scope agreed after the two audits of 4.3.8. Nothing about NFC data, the Worker name or the Durable Object migrations changed; every existing tag keeps working.

- **Per-address limits now see the real address on every request.** In 4.3.8 the front Worker added the caller's address only to POST requests, so GET requests carried none (the new read limit was skipped) and a client-supplied `x-node-ip` header on GET was trusted (a limit could be dodged, or a victim's address locked out). The front Worker now overwrites that header on **every** `/api/*` request from the Cloudflare address. New `test/router.test.mjs` drives the real Worker into a real room; it fails against 4.3.8 and passes now. (The 4.3.8 limiter tests had called the room directly with a hand-written header, which is why the gap was invisible.)
- **File transfer works again.** The message handed to the encryptor carried a local handle to the whole room object; it is circular, serialising threw, the error was swallowed, and nothing reached the wire. The sender saw its own card, the receiver never got one. The handle is now stripped before sending. Checked in two browsers: text file, 700 KB binary (byte-identical SHA-256 after download) and a two-file bundle.
- **XSS review of every dynamic-markup sink.** Nicknames, messages, room names, file names, avatars, brand and admin text were already escaped or rendered as text. Two real findings fixed: (1) a peer's `totalVolumes` in a file-start message went into the card unescaped (HTML injection; the CSP blocked script, but markup could be injected); file-start metadata is now validated and counters are coerced to numbers; (2) the received-file Download button used an inline `onclick`, which the CSP blocks, so it silently did nothing; it now uses one delegated listener. `test/xss.test.mjs` also counts `innerHTML` sinks so a new one has to be reviewed.
- **Mobile.** The last message is no longer hidden under the composer (a rule in `system-ui.css` overrode the phone padding). Short messages alone in a room ("ok") no longer wrap the time line over the text.
- **Light mode.** Your own file card is readable (white text on light grey before).
- **Dark mode.** The composer in private mode is readable (light text on a light purple fill before).
- **Private bubbles** are solid purple, no gradient plus ring. The upload dialog background and border sit on the right element.
- **Login page scrolls on short screens** instead of clipping the form.
- **Accessibility.** The Enter and Send buttons get translated `aria-label`s; settings buttons are `type="button"`.
- **deploy.cmd** builds the claim key without the `for /f` quote-stripping trap and reads the live URL with `tokens=1`. *Not run on a real Windows machine; the fix follows cmd's documented quote rules.*
- **Docs corrected.** The 4.3.8 entry said one claim sequence was documented identically in README, MANUAL and the setup site; that was wrong (the Deploy-button steps said to leave every field empty although `CLAIM_TOKEN` is required). README and MANUAL now match the site: the token is the one value you type. Test-suite count updated to fifteen.

## 4.3.8 (recovery loop closed, per-tab tables, read limits, release hygiene)

Scope agreed after the audit of 4.3.7. Nothing about NFC data, the Worker name or the Durable Object migrations changed; every existing tag, active or not yet activated, keeps working.

- **New-phone recovery now works.** The login page of a claimed node shows **Node owner? Restore access** (only on a device that is not the owner). Pick the Owner backup file, enter the passphrase, done. Before, "Restore from backup" lived inside the admin pane that only an existing owner could open. **Owner link** (Settings → Owner credential → Copy owner link) hands owner access to another device; opening it adds the key and asks for the backup so tag links come out exactly as printed.
- **No more silent wrong links.** Creating a tag, resetting a link or showing a link on a device without the master seed now stops and offers the restore dialog, instead of deriving links from a fresh random seed.
- **Tables are per browser tab.** The flow context (which table, which group key) is kept in `sessionStorage` first, so two tabs on two different tags no longer read each other's table. `localStorage` stays as a fallback for a tab that has not seen a tag link yet.
- **Claim race.** A claim link in the address bar no longer races the "claim this node" prompt; the prompt is skipped while a link is being handled.
- **Read endpoints are rate limited.** Flow GET and Table-bottle GET: 12 requests per minute per device id and 90 per minute per address (hashed). A normal client polls twice a minute. Counters live in `getrl:` keys and are swept by the alarm.
- **Request bodies are capped by real bytes.** `readJson` counts UTF-8 bytes while streaming and stops reading at 64 KiB, with or without `Content-Length` (before: character count after buffering the whole body).
- **Owner backup KDF: PBKDF2-SHA-256, 600,000 rounds** (file format `nfc-owner-backup-v2`, rounds recorded in the file, clamped to 100,000–2,000,000 on read). v1 files (150,000 rounds) still open.
- **Release tag comes from `package.json`.** CI computes `v<version>`, and fails if `package-lock.json` or `CHANGELOG.md` do not match.
- **Docs aligned:** 60 connections per address / 300 per node, thirteen test suites, one claim sequence in README, MANUAL and the setup site, `npm install` before tests, the flow button says "Send" and the confirmation says "Sent to the other tables."
- New test: `recovery` (backup v1/v2, hostile iteration counts, restore on an empty device, owner link, per-tab context); `hardening` gained byte-cap and read-limit cases.

Not in this release (on purpose): authenticating Flow reads with a tag-key proof (needs a compatibility design for already-printed tags), WebSocket message size/rate tiers.

## 4.3.7 (one skin, brand-driven, light + dark; merge of 4.3.6 and 4.3.2-hardened)

Built on the 4.3.6 source (claim modal, CI dry-run, NAT limits, claim-ui test) with the 4.3.2-hardened fixes put back.

- **Skin follows the brand colour.** The system-style skin reads tokens only. `--color-accent` (from Brand settings) now drives the login button, send button, own bubbles, active room, focus rings, dialog buttons and settings controls. The text on top of the accent is chosen automatically (white, or black for light colours such as yellow).
- **Dark mode, complete.** One dark token set (true-black grey ramp, system-dark blue default) replaces the half-finished block in `modern.css`. Covers login, chat, sidebar, settings, admin, dialogs, claim modal, upload sheet, menus, flow-bottle dialogs and the emoji picker. `color-scheme: light dark` so native controls follow.
- **Plaintext report attachment is OFF by default.** New owner switch in Node Admin → Security ("Let reporters attach the exact text"). While off, the Worker discards any attached text even if a client sends it, and the report form does not offer it.
- **Recovery wording unified** in `package.json`, `wrangler.toml`, `MANUAL-EN.md` and `deploy.cmd`: the claim token works once; recovery is the encrypted Owner backup, or a new `CLAIM_TOKEN` together with a new `RESET_OWNER`. `package-lock.json` now matches the version.
- **`deploy.cmd` can no longer publish a stale `dist/`.** If the source tree is present it always rebuilds; the shipped `dist/` is used only by the portable bundle (no `client/`). `dist/` is rebuilt for this release.
- **Accessibility:** composer is keyboard-focusable, join/send controls are real keyboard targets (Enter/Space), icons use `currentColor`.
- **Security headers** on every API response (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `frame-ancestors 'none'`); assets keep the full CSP from 4.3.6.
- Image `src` is limited to inline raster images (one shared `safeImageSrc`).
- New tests: `hardening` (plaintext switch, IP hashing, limits, headers) and `theme` (brand colour contrast, no hardcoded accent, dark token set).

## 4.3.6 (claim overlay visibility, brand gradients, dark mode & CI dry-run)

- **Claim overlay fix:** Added `.show` class to `#claim-panel` overlay so unclaimed nodes render visibly instead of staying at `opacity: 0`; added backdrop click-to-close, focus trap, and focus restoration.
- **Brand gradients & dark mode:** `.login-btn`, `.send-message-btn`, and `.bubble.me` now derive from `var(--color-accent)` instead of hardcoded `#4f46e5`; added `@media (prefers-color-scheme: dark)` tokens, opaque `.settings-header`, centered `.login-container`, and live `renderLegalBar()` refresh on `languageChange`.
- **CI dry-run target:** `portable-bundle.yml` now runs `wrangler deploy --dry-run` inside `base/unpacked/portable` and verifies `client/js/util.aead.js`.

## 4.3.5 (hardening + portable bundle + UX polish)

- **Portable bundle fix:** CI now copies `client/js/util.aead.js` alongside `worker/` and runs `npx wrangler deploy --dry-run` before packing.
- **Claim UX & security:** Unclaimed node prompt now renders inside an accessible modal overlay (`role="dialog"`, `aria-modal`, close button, Esc), aligns token length validation to 20–64 chars, and maps `claim_token_used` / `bad_claim_token` in all 5 languages. `deploy.cmd` clarifies that `claim-token.txt` is one-time use.
- **Brand accent propagation:** Setting `accentColor` now updates `--color-accent-hover` and `--color-accent-soft` via `color-mix()`.
- **Shared-NAT friendly limits:** Raised `MAX_CONN_PER_IP` to 60 and `FLOW_PER_IP_DAY` to 24; hardened `showImageModal()` with `safeImageSrc()`.

## 4.3.2 – 4.3.4 (security & compliance pass)

- Restored Worker CSP + security response headers (`frame-ancestors 'none'`, `nosniff`, `no-referrer`), persistent DO-backed claim throttling, `safeImageSrc()` Data URL whitelist, and `readJson()` 64KB body cap.
- Added Preferences / Node Admin tabs with keyboard ARIA support, `Legal Bar` with built-in Terms/Privacy fallback, owner `ensureOwnerFlowGroup()` derivation on tag creation, independent `tid` Flow threads, and EN/ZH bilingual `site/index.html` with local `CLAIM_TOKEN` generator.

## 4.3.1 (vendor-neutral delivery)

- **No vendor brand in the shipped app.** Flow/Tag localStorage keys moved
  from a vendor-prefixed name to `chat.flow.*`; no vendor string remains in `dist/`.
- **Neutral CI base asset.** The permanent runtime base is now
  `portable-base-v1.0.zip`, and the upstream/fork gates point at the neutral
  public repository.
- Buyers deploy their own node from the neutral setup page; the operator name,
  legal terms and contact details are supplied by the buyer, not the software
  author. No functional change to rooms, encryption or UI.

## 4.3.0 (owner settings UI/UX redesign)

- **Wider, calmer settings drawer.** The settings panel is now 380px wide
  (up from 260px), so labels, fields and buttons no longer stack into a
  cramped single-character column. The mobile breakpoint matches.
- **Readable descriptions.** Setting descriptions use normal word wrapping
  instead of breaking into a tall vertical strip of single characters.
- **Full-width fields, single-column forms.** Admin and owner forms put the
  label above the control and give inputs the full row width; toggles stay on
  one line. NFC action rows use a clean two-column grid.
- **Clear button hierarchy.** Save / Create / Download read as primary
  actions, Reset / Delete / Clear as destructive actions. Bottle and
  display-name buttons share the same theme tokens as the rest of the UI,
  ending the stray purple look.
- **No more white boxes in settings.** Claim panel, QR area, admin table,
  bottle cards and dialogs share one themed surface with rounded corners,
  soft shadows and focus-visible states — consistent with the rest of the
  app and readable in light and dark themes.
- Five languages stay in sync; no visual change alters owner workflows or
  the encrypted transport.

## 4.2.1 (sticker link clarity + Web NFC fixes)

- The settings page now shows **one** sticker link: a stable tag link rebuilt
  from the master seed. The classic room link is no longer presented as a
  write-to-tag link, and the owner credential moved into its own section with
  a clear warning. Multi-tag owners get a selector.
- `writeTagWithWebNfc()` passes `overwrite: true`, so factory-prefilled or
  previously written tags no longer fail. Capability detection now requires
  a secure top-level context, and `NotAllowedError` / `NotSupportedError` /
  `NetworkError` produce distinct, actionable messages instead of "not
  supported". Copy-and-NFC-Tools remains available as a fallback.
- Fixed the invisible "Hide QR code" button: `.nfc-qr { display:flex }`
  overrode the UA `[hidden]` rule; an explicit `.nfc-qr[hidden]` rule now wins.
- Admin and report forms use a two-column grid instead of a horizontal flex
  row, so labels no longer collapse to one character per line on a phone.
  Long fingerprints and links wrap anywhere.
- **Reset link now really invalidates a printed sticker.** The version is in
  the link (`&v=`), the client compares it with the server's current version,
  and the server rejects a mismatch with 4412. Old v1 stickers without `&v=`
  keep working until reset. Also added 4407 to the close-code list so outside
  opening hours shows a message.
- **Decision recorded:** table bottles stay end-to-end encrypted. The node
  stores only ciphertext, so there is no server-side keyword filtering and no
  central moderation inbox. The owner can still read a note by opening the
  sticker link in their own browser; the admin panel offers delete, device
  block, pause and opt-in reports. This supersedes the earlier "owner-readable
  for moderation" option — the vendor must never hold readable content.
- **Engineering follow-up before release:** the bundle workflow now targets a
  new `v4.2.1` Release, so pushing never overwrites the shipped `v4.2` assets.
  The accidentally dropped `.gitattributes` and `.dev.vars.example` are
  restored — CRLF stays locked across checkouts and the Deploy button's
  `CLAIM_TOKEN` guide stays intact. Neutral asset names are unchanged.

## 4.2.0 (engineering follow-up)

- Added `.gitattributes` so `deploy.cmd`/`*.bat` always stay CRLF, shell
  scripts stay LF, and `dist/` plus image assets stay byte-exact in git —
  the CRLF fix can no longer regress through a checkout on another machine.
- Release assets use neutral names: the product zip is `portable-win.zip`,
  the source kit is `portable-source.zip`, both under the `v4.2` Release.
  The workflow renames the permanent v1.0 base bundle's legacy top folder
  to `portable` when packing, so buyers never see a vendor folder name.
  The v1.0 base asset itself is untouched.
- The bundle job is gated to the upstream repository, so forks without the
  permanent base asset no longer fail on every push.

## 4.2.0 (stable identity, recoverable links, encrypted table bottles)

### Fixed
- **Removed the 24-hour RSA rotation and the idle `pendingKeyRotation` sweep.**
  Browsers pin a node's first fingerprint; the old automatic rotation locked
  out every returning visitor. The owner can now explicitly re-trust a node
  after a genuine redeploy from Settings → Node administration.
- **CI guard corrected** from the old vendor-prefixed key to `nfc_owner_node`; that was
  the only failing grep in the workflow.
- **Deploy-button path is no longer a dead end.** The Deploy button offers
  `CLAIM_TOKEN` as a form field (`.dev.vars.example` + `cloudflare.bindings`),
  an unclaimed node shows a one-field claim panel, and the setup page and
  manual no longer promise a `claim-link.txt` the button never creates.
- `deploy.cmd` rewritten with CRLF line endings; `package-lock.json`
  regenerated from `package.json`; package version set to 4.2.0.
- `util.image.js` now uses the shared i18n module instead of a private `t()`,
  so the over-8 MB message is translated in all five languages.

### Changed
- **CLAIM_TOKEN is redeemed once.** The Worker returns a fresh random owner
  secret over the encrypted channel; the token is never stored and cannot be
  used as an owner credential afterwards.
- **tagKey is derived from an independent master seed** with HKDF, not from the
  owner secret. All sticker links can be rebuilt after a new phone or a cleared
  browser; `version + 1` invalidates a printed sticker. The seed and owner
  secret travel only in a passphrase-encrypted backup file.
- **Reports are structured by default.** A fixed reason code is stored; exact
  text is only saved when the reporter explicitly opts in. The privacy policy
  now states that exception plainly.
- Added business-hours support per tag (default off, cross-midnight and owner
  timezone handled on the server, with a clear visitor message).

### Added
- **Encrypted table bottles.** Notes are sealed in the browser with a key
  derived from the tag key; the Worker stores only ciphertext for up to 72
  hours, with a 50-per-table cap, device rate limit, device ban, pause and
  per-tag disable. A 6-hour Durable Object alarm sweeps expired keys.
- Owner backup UI (download/restore with a passphrase), link reset button and
  recoverable link display in the tag list.
- 10 new structural tests; total 130 assertions across 6 suites.

### Notes
- The `#b=` fragment bottle from 4.1.0 is unchanged and still public. It is a
  shareable link, not a table bottle. This release does not implement
  cross-owner delivery or the heavy five-tab admin console.
- Server-side content filtering is impossible once bottles are encrypted.
  Moderation relies on the four owner controls plus opt-in reports.

## 4.1.0 (message in a bottle)

### Added
- **Message in a bottle, with no server at all.** The whole bottle is packed
  into the URL fragment as `#b=b1.<deflate + base64url>`, so it never reaches a
  server or any log. Every deployment runs the same build, so a bottle written
  on one buyer's node opens on any other buyer's node; the "sea" is whatever
  group chat, forum or poster the link is shared in.
- Bottles can be passed on: each person adds a line and throws it back, so the
  chain grows. Up to 8 hops, 500 characters per message, 15 for the name.
- Web Share API on phones, clipboard on desktops; the last 20 bottles opened
  are kept on the device only.
- `client/js/util.bottle.js`, 28 encoding/limit/link tests and 7 UI smoke
  tests. The UI tests also assert that bottle text never goes through
  `innerHTML`.
- 31 new UI strings translated into all five languages.

### Fixed
- The bottle overlay had no DOM id, so its close button and repeat openings
  could not find it. Fixed.

### Notes
- Bottles are deliberately **not encrypted**: to be picked up by a stranger
  the text has to be readable by whoever holds the link. The UI says so
  plainly and warns against putting secrets in a bottle. No central service
  stores or moderates anything.

## 4.0.0 (white-label, stable tag links, AEAD)

Breaking changes are listed first; a fresh deployment is assumed, so no
migration path is provided.

### Breaking
- **Encryption replaced.** The unauthenticated AES-256-CBC and bare ChaCha20
  paths are gone. All messages now use ChaCha20-Poly1305 (RFC 8439) AEAD with a
  fresh nonce per message, and the wire format is `v2|<nonce>|<ct>|<tag>`. A
  packet that fails authentication is dropped instead of being processed. Old
  `v1` packets are rejected.
- **Node claiming requires a token.** A freshly deployed node can no longer be
  claimed by whoever creates a room first. `deploy.cmd` generates a one-time
  `CLAIM_TOKEN`, prints a claim link and saves `claim-link.txt` and
  `claim-token.txt`. A node with neither `CLAIM_TOKEN` nor `ALLOW_UNCLAIMED=1`
  refuses to be claimed at all.
- **Internal identifiers renamed.** Storage keys, PBKDF2 salts and HKDF domain
  separators no longer carry a vendor name (`nfc_owner_node`, `nfc_device`,
  `nfc_idle`, `nfc-room-v4|`, `nfc-tag|`, `nfc-tag-salt-v4`). Rooms and devices
  from 3.x are therefore not carried over.
- **Dependencies removed.** `aes-js` and `js-chacha20` are gone; the AEAD
  implementation is local and synchronous, so the message path needed no async
  conversion.
- **Server key is pinned.** Browsers remember the server key fingerprint they
  first saw and refuse to connect if it changes, instead of silently accepting
  a new key. A configured `pinnedServerKeyFingerprint` is honoured.
- **Room lifetime is free-form.** The four presets are replaced by any whole
  number of hours from 0 to 8760 (0 = never).

### Added
- **Stable tag links with automatic rotation.** A tag carries `#t=<TAG_ID>&k=<TAG_KEY>`
  and is written once. The room name and password are derived in the browser
  with HKDF from the tag key and a day index the server supplies, so everyone
  who taps on the same day lands in the same room and the next day is a fresh
  room — with no rewriting of the tag. Modes: fixed, daily, weekly. Validity is
  a per-tag number of days (1 = today only, 0 = never). The server never sees
  the tag key, the room name or the password.
- **Buyer admin panel** (Settings → Node administration): branding, tag
  management, security (key fingerprint + emergency shut-off), abuse reports.
- **White-label branding.** `brand.json` ships neutral defaults and the admin
  panel overrides them at runtime, so a buyer renames the node without
  redeploying or rewriting tags. Every user-visible vendor string is gone from
  the app; the ISC attribution stays in `LICENSE` and the source, where the
  licence requires it.
- **Abuse reports.** Visitors can report a room from Settings. A report stores
  only the room hash, a timestamp and a coarse caller hash — never message
  content, which the node cannot read. Rate limited to one per 60 seconds, 200
  kept, optional `REPORT_WEBHOOK_URL`.
- **Web NFC writing.** On Android in Chrome the app can write the tag directly,
  so no separate NFC app is needed. A bundled QR encoder (versions 1–10, error
  correction M) provides a fallback for posters and counters.
- **Policy templates.** `docs/ACCEPTABLE-USE.md` and `docs/PRIVACY-POLICY.md`
  are starting points to adapt, not finished policies.
- **New public endpoints:** `GET /api/brand`, `GET /api/tag/<id>` (returns the
  current day index and server time), `POST /api/report`, `GET /api/status`.
- **New admin endpoints:** `GET /api/admin/state`, `POST /api/admin/brand`,
  `POST|PUT|DELETE /api/admin/tag[/<id>]`, `POST /api/admin/disable`,
  `POST /api/admin/reports/clear`. The owner secret is re-checked on every
  request.
- **Tests.** `npm test` runs three suites with plain Node: AEAD against RFC 8439
  vectors plus 200 random round-trips cross-checked against Node's native
  `chacha20-poly1305`; tag and brand config; and QR encoding round-tripped
  through a real decoder for all versions 1–10. 85 assertions, no test
  framework.

### Fixed
- `decryptMessage` returned `{}` on failure, which let forged packets reach the
  action handlers. It now returns `null` and the caller drops the packet.
- `client.joining` was never reset after a join attempt, so a second attempt
  could be refused. Added `clearJoining()`.
- The English `meta.og_title` and `meta.twitter_title`, and the French
  `meta.twitter_title`, carried Spanish text. All are now correct.
- `nfc.joining_tag` contained a double-escaped `\\u2019`, which rendered
  literally. Fixed.
- The setup page linked to a specific vendor repository and release, which
  would have handed buyers a node they did not control. It now reads
  `site/config.js` and disables the Deploy button until `deployRepo` points at
  the buyer's own fork.
- The settings panel read `rd.tagKey`, which was never stored, so a tag room
  could not show its own stable link. The tag key is now kept in memory on the
  device that opened the tag link, and a missing key falls back to the derived
  room link instead of printing a link that could not work.
- 84 new UI strings are translated into all five languages; previously they
  existed only as English fallbacks.

### Changed
- The setup page is a template: neutral branding, deployment from the buyer's
  own fork, a claim step, a branding step, a tag step and a responsibilities
  step.
- `deploy.cmd` is de-branded, generates the claim token, passes it with
  `--var`, and prints the claim link.
- `wrangler.toml` documents `CLAIM_TOKEN`, `ALLOW_UNCLAIMED`,
  `REPORT_WEBHOOK_URL` and `RESET_OWNER`.
- `package.json` and `vite.config.js` are de-branded and no longer reference
  the removed crypto packages.
- Room membership can be capped per tag with `maxMembers`.

## 3.1.05 (avatar & dialog polish)
- Fixed (settings): native browser `alert()` / `confirm()` / `prompt()` popups are replaced with a themed in-app dialog that uses the same rounded card, accent buttons and backdrop as the rest of the UI.
- Changed (avatars): avatar settings now affect **only your own avatar**. Other members always get a DiceBear illustration derived from their nickname, so a photo can never contradict someone else's name or gender.
- Changed (avatars): illustrations are the default again. Sample photos are opt-in, with female/male pools (`01`–`06` / `07`–`12`) and a "Shuffle" button that rotates only within the selected pool.
- Fixed (provenance): the 12 WebP portraits are documented as AI-generated sample images, not real users and not stock photos. The note is in Settings and in `client/public/avatars/README.md`; no third-party licence claims remain.
- Updated: all five languages now carry 193 unique keys, including the new dialog, avatar and notification strings.
- Packaging: CI now uploads both the source kit and the rebuilt portable Windows zip to Release v3.1; the permanent v1.0 base asset stays untouched.

## 3.1.04 (photorealistic avatars)
- Added: 12 built-in photorealistic avatars (6 men, 6 women, diverse looks) replace the default cartoon avatars. They are bundled locally (~67 KB total WebP), require no network, and are fixed per nickname by hash so the same name always gets the same face.
- Added: Settings → Your profile → Avatar style switch, with "Photos" (default) and "Illustrations" (original DiceBear). Switching re-renders every avatar in place without leaving the room.
- Fixed (i18n regression from 3.1.03): removed 18 English strings that had shadowed the original French translations; the French text is restored. The key-count CI check now handles both single- and double-quoted values and rejects duplicates.
- Added: 4 new avatar-style strings in all five languages (182 keys each, no duplicates).

## 3.1.03 (translation fixes)
- Fixed (i18n): four strings that existed only in Chinese (`nfc.bytes_215`, `nfc.open_room_first2`, `nfc.use_215`, `system.room_bad`) are now present in all five languages.
- Fixed (i18n): Spanish, French and German `file.files_selected` were missing the `{count}` / `{size}` placeholders, so the file count and total size never appeared. All languages now carry both placeholders.
- Fixed (i18n regression): an earlier 3.1.03 build appended 18 English strings to the French dictionary, which shadowed the original French translations (values containing apostrophes are double-quoted, e.g. `"Nom d'utilisateur"`). Those duplicates are removed; the French text is restored. All five dictionaries now have 178 unique keys.
- Fixed (CI): the key-count check now matches both single- and double-quoted values and rejects duplicate keys, instead of only counting single-quoted values (which falsely reported French as missing 18 keys and then let the duplicates through).

## 3.1.02 (merged refinements)
- Changed: `deploy.cmd` now uses the prebuilt `dist/` when present (no local rebuild on the buyer's machine) and ends with a clear "create your first room NOW" reminder, since the first room creator owns the node.
- Fixed (mobile): the last chat bubbles were hidden behind the fixed message bar; bottom padding on `.chat-area` now clears it (96px).
- Fixed (mobile): the settings drawer was only 60% wide and squeezed the new owner controls; it is now 86% wide, capped at 360px.
- Fixed (docs): MANUAL-EN no longer tells owners to bookmark `&owner=1` / `&name=Owner` (removed in 3.1) and now recommends 8-character passwords for offline notes.
- Changed (CI): the portable-bundle workflow also triggers on `dist/**` and `deploy.cmd`, copies and verifies `deploy.cmd` from the repo, and checks the owner-secret and prebuilt-dist markers before packing.
- Kept from 3.1.1: full English/Spanish/French/German dictionaries, pinned `v3.1` download link and release tag, `package-lock.json` at 3.1.0, zero third-party CDN requests.

## 3.1.1 (packaging fixes)
- Fixed (privacy): the setup page no longer loads Google Fonts either — it now uses the system font stack, so no page in the kit contacts a third-party CDN.
- Fixed (i18n): all 55 new v3.1 strings (NFC tap link, owner link, privacy, idle exit, room controls, offline messages, join errors) are now translated into English, Spanish, French and German; previously they existed only in Chinese and fell back to English everywhere else.
- Fixed: the Windows downloader link is pinned to the `v3.1` release tag instead of `releases/latest`, so a later unrelated release cannot break the download. The portable-bundle workflow now targets `v3.1` too.
- Fixed: removed the stale `build-check/` directory (it held an old v3.0 build) from the shipped source tree.
- Changed: the portable deployer README now states that the first person to create a room owns the node — do it immediately after deploying — and warns that the Owner link must be kept private.
- Rebuilt: `dist/` and the portable Windows zip regenerated from this source; app files verified byte-identical across both packages.

## 3.1.0
- Changed (core rule): **a node is closed by default.** Only the node owner can create rooms. The first person to create a room on a fresh node becomes its owner automatically (no extra step). After that, a stranger who knows the web address can open the page but cannot create a room or enter one that does not exist; they get "This tag is not set up on this node". Guests tapping the owner's tag still go straight in. `ALLOWED_ROOMS` is no longer needed for this (it stays as an optional extra).
- Added: `RESET_OWNER` (optional variable). Change its value in the Cloudflare dashboard to take the node back if the owner link is lost; existing tags keep working.
- Fixed: after a refused join the Enter button stayed disabled, so the person could not retry.
- Fixed: the room creator could not see "NFC Tap Link" / Copy. Owner status used to depend on typing the name "Owner". It is now decided by the server from a secret kept on the creator's phone, so anyone who creates a room from the login form is its owner.
- Added: owner link (Settings -> NFC Tap Link). One owner secret per node; opening the link on another phone restores owner controls and lets that phone create rooms. `owner=1` / `name=Owner` no longer grant anything.
- Added: room controls for the owner: block members from sharing, room lifetime (1 / 7 / 30 days after the last person leaves), and Close room. Closed or expired links show a clear message; the owner walking back in reopens the room.
- Added: auto sign-out after 15 / 30 / 60 minutes without activity (default 30; Settings -> Privacy).
- Added: notes for later. Alone in a room, a text note is encrypted in the browser (AES-GCM, key from room name + password), held up to 7 days (20 notes, 1000 characters) and deleted as soon as the next person receives it. Needs a password of 8+ characters.
- Changed: the same room name with a different password is now a separate room on the server (it used to share a member list). A stranger cannot claim a room name you have not created yet.
- Changed: per-address (20) and node-wide (300) connection caps and a 100-room cap, so a stranger cannot use up the free Cloudflare quota.
- Fixed: the "Room ready — open Settings -> NFC Tap Link" hint was shown to visitors who have no such setting. Only the owner sees it.
- Fixed (privacy): no more requests to Google Fonts or jsDelivr. The font is the system font and the emoji data ships with the app.
- Fixed: NFC banners and the settings block use the translation table (Chinese added; es/fr/de fall back to English for the new strings).
- Fixed: composing while alone used to look sent but went nowhere; photos/files while alone now say so.

## 3.0.0
- Fixed: tap alerts now fire when any member joins a room, not only when the room was empty. A per-room 10-minute cooldown prevents duplicate notices from client refreshes or the owner's own return.
- Docs: the manual now explains tap alerts, Bark / forwarder setup, and how the owner can rejoin as `Owner` from a saved bookmark; README and troubleshooting updated.
- Changed: the setup page command strip is a soft tinted two-column panel instead of a dark block, and the Deploy button uses the same indigo gradient as the hero. On phones the steps stack in one column, the hero title shrinks, and the guide anchor clears the sticky header.
- Fixed: the login form now uses visible field labels above each input instead of a floating label that collapsed onto the border on focus; labels and the submit button use consistent Title Case ("Username", "Room Name", "Room Password", "Enter room"). Placeholders guide input without replacing labels.
- Changed: the login card has cleaner spacing, a softer focus ring and a refined primary button; the footer year is updated to 2026.
- Fixed (security/privacy): the Share action now produces a `#room=&pwd=` link instead of a reversible base64 `?r=&p=` link, so room credentials stay in the browser fragment and never reach server logs. The old decoder remains only for reading legacy links.
- Fixed: the room allow-list rejection (4403) now rolls the UI back to login, resets the Enter button and removes the dead room instead of leaving a ghost chat room.
- Fixed: `myId` is now delivered from the server in the member list, so "(me)" marking, online counts and private-chat targets are correct.
- Fixed: modal URL autofill used the wrong element-id order; file uploads now lock their destination room so switching rooms mid-transfer cannot misroute chunks; input filtering no longer blocks punctuation (e.g. `work_tmp` or symbol passwords).
- Fixed: file names are escaped in the upload list (XSS); desktop notifications have correct spacing; several help/tooltip strings use i18n and were rewritten in idiomatic English.
- Changed: mobile zoom is no longer globally disabled; the empty member-tabs row is hidden. Serving public key pinning was intentionally NOT added — it would break reconnects after the worker rotates keys.
- Fixed: received chat bubbles no longer collapse to a narrow column. The wrapper now has a definite width and each bubble sizes to its content, so short messages stay on one line and long ones wrap naturally. Guest names such as `Guest_5JHK5JHK` no longer break across lines.
- Added: display name can be changed after joining. Settings → Your profile has a Display name field; the new name is broadcast to everyone in the room over the existing encrypted channel, no reconnect needed. Tap-in guests get a one-time hint pointing to this setting.
- Changed: the NFC Tap Link / tag-writing section is now owner-only. Visitors see only Profile, Notifications, Language and Theme. Owner is detected from a `name=Owner` or `owner=1` link.
- Added: Spanish, French and German UI translations. The language picker is generated from available languages and untranslated strings fall back to English.

## 2.2.0
- Fixed: "Enter a Room" in the sidebar opened a hidden modal; the modal now gets the `open` class and can be closed from the backdrop.
- Fixed: WebSocket close handling threw when the client had already been removed, and `splice(indexOf(...), 1)` could delete the wrong member. Channel membership is now cleaned up consistently.
- Fixed: RSA key initialization could run twice on cold start; a shared promise now guarantees one init and allows a retry after failure.
- Fixed: Worker `logEvent()` had `|| true`, so debug logs were always emitted. Production debug logging is now off; raw frames and decrypted payloads are no longer logged.
- Fixed: browser debug mode is off in the shipped build; decrypted chat content is no longer written to the console.
- Changed: NFC capacity hint now counts the exact NDEF URI record plus TLV framing (URI prefix compression, UTF-8 bytes) against 144 B / 504 B tag memory, and still asks for a read-back-and-compare after writing.
- Changed: setup page says "Retry deployment" for the subdomain case, explains iPhone antenna position and the live-room-only behaviour, links to the versionless portable ZIP, and warns that pressing Deploy twice creates a second GitHub repo.
- Changed: consolidated the landing page to a single canonical `site/index.html`; `/setup` and `/setup/` rewrite to it explicitly.
- Added: `.github/workflows/portable-bundle.yml` rebuilds and verifies the portable release asset from source on every relevant push, so the downloadable ZIP cannot silently fall behind the code.
- Changed: the portable deployer is rebuilt from the 2.2.0 `dist/`, `worker/` and `wrangler.toml`, and shipped as the portable Windows zip. The old `[vars] MODE = "chat"` is gone and `keep_vars = true` is present in the shipped config.
- Added: a Random button next to the password field, and a post-join hint on how to copy the NFC tap link.
- Changed: the chat interface now uses a consolidated modern design layer (`client/css/modern.css`) with Inter typography, neutral surfaces, refined bubbles, composer and panels. All JavaScript selectors are unchanged.

## 2.1.0
- Fixed: file message bubbles collapsed (file name cut to one letter, size wrapped).
- Fixed: when the node's room allow-list refuses a room, the app said "Connected" and retried every 3 seconds forever. It now shows "This node does not allow that room" and stops retrying.
- Fixed: a tag link with a room name or password over 15 characters is rejected with a clear message instead of joining a truncated room.
- Fixed: a call to an undefined `setStatus()` made the "could not join" path on tap links unreachable; removed.
- Added back `.gitignore` (node_modules, .wrangler, .dev.vars, .env). `dist/` stays committed.
- Manual: troubleshooting rows updated.

## 2.0.0
- Apple-style UI: SF-style font stack, iOS colors, frosted panels, iMessage-blue bubbles.
- New default wallpaper: soft Apple-style gradients (7 themes, no pattern).
- Fixed: User Guide page was blank.
- Fixed: on phones the chat was shifted 16px right and the right edge of your own bubbles was clipped.
- Fixed: oversized "Enter a Room" icon in the sidebar.
- Fixed: image preview, chat header and file-transfer styles that the redesign had dropped.
- Fixed: on phones the message bar covered the sidebar.
- Login card: help button top-right, title centered, footer below the card.
- Deploy: `keep_vars = true` in wrangler.toml, so the default Deploy command works and buyers change no settings.
- README / MANUAL: new 3-step deploy path, US spelling.
