# NFC One-Tap Chat Kit — Setup Manual (English)

A private, end-to-end encrypted chat room that opens when you tap an NFC tag.
No app, no account for the people you chat with, and no subscription.

**How it works, in one sentence:** you publish one small serverless app to your
own free Cloudflare account, write one link onto an NFC tag, and anyone who
taps that tag lands directly inside your room.

Only **one** person — the tag owner — needs a Cloudflare account. Everyone else
just taps.

---

## 0. Before you start (5 minutes)

| You need | Notes |
|---|---|
| A computer (Windows / macOS / Linux) | Used once, for setup only |
| Node.js 18 or newer | Free, from nodejs.org. Only needed when deploying from your computer |
| A free Cloudflare account | Sign up at dash.cloudflare.com. No card, no paid plan |
| A GitHub account | Only if you use the one-click Deploy button |
| An NFC-capable phone | iPhone XS / XR or newer, or any Android phone with NFC |
| An NFC tag | Any rewritable NTAG213 or NTAG215 |

You do **not** need: a domain name, a web host, a subscription, an Apple
Developer account, or an app from any store.

Messages are live only: both people must keep the room open at the same time to
exchange messages. Live messages are never stored, and closing the page loses
the conversation. The one exception is a note left while you are alone (see
"Notes for later").

---

## 1. Install Node.js (only for deploying from your computer)

Download the **LTS** version from <https://nodejs.org> and install it with the
default options. To check it worked, open a terminal and run:

```
node --version
```

Anything starting with `v18`, `v20`, `v22` or higher is fine.

> Skipping this step is the single most common cause of setup failure. The
> `deploy.cmd` script will tell you clearly if Node.js is missing.

---

## 2. Publish your node

### Easiest: the Deploy button (no Node.js needed)

**Deploy your own copy.** The **Deploy to Cloudflare** button makes your own copy
of the code in your own GitHub account automatically and builds your node from
it. If you start from the GitHub repository page instead, fork it first and press
the button on your fork. If you deploy somebody else's repository, you get a node
that someone else can change.

1. Click **Deploy to Cloudflare** (on the setup page or in the README of your
   fork). Sign in to Cloudflare and GitHub, and click **Authorize** when asked.
2. Leave every field as it is and click **Deploy**. Nothing has to be typed,
   copied or pasted — no token, no command.
3. When it finishes, Cloudflare shows a `*.workers.dev` address. Open it right
   away and click **Yes, this is my node**. That is your chat node, now yours.

If Cloudflare asks you to choose a `workers.dev` name (new accounts only), pick
any name and continue.

> The click claims the node once: the server hands a fresh random owner key to
> your browser, and nobody else can claim the node afterwards. **Until you click,
> anyone who opens the address could claim it**, so open it yourself right after
> deployment and do not share it first. The address is not secret in any strong
> sense: you chose its `workers.dev` name yourself, and a node on your own
> domain is listed in public certificate logs, so scanners find it within
> minutes. If you attach your own domain, claim the node before you attach it.
> An optional `CLAIM_TOKEN` is still honoured if you want to hand ownership to
> one named person — see "If you deployed by hand" below.

### Alternative: deploy from your computer

Unzip the kit anywhere — a normal folder such as `Documents\nfc-kit` is fine.
Avoid a path with unusual characters.

**Windows:** double-click **`deploy.cmd`**.

**macOS / Linux:** open a terminal in the kit folder and run:

```
npm install && npm run build && npx wrangler deploy
```

Then open the `*.workers.dev` address it prints and click **Yes, this is my
node**.

The Windows script does five things: finds Node.js → installs dependencies →
builds the web app → generates a one-time owner token for you → publishes it to
Cloudflare. You type nothing; the claim link it opens at the end already
carries the token.

The first run opens a browser and asks you to log in to Cloudflare and click
**Allow**. This is Cloudflare's normal authorization step; it grants Wrangler
permission to deploy into *your* account.

**Brand-new Cloudflare account:** Cloudflare requires one `workers.dev`
subdomain before anything can be published to it. If your account does not have
one yet, the script stops once and tells you exactly where to click (Workers and
Pages → **Set up a subdomain**, free, one time). Pick any name, then double-click
`deploy.cmd` again. Nothing is left half-written.

When it finishes you will see:

```
YOUR NODE IS LIVE
https://your-node.your-subdomain.workers.dev

STEP 1 - open this link once to make the node yours:
https://your-node.your-subdomain.workers.dev/#claim=xxxxxxxxxxxxxxxxxxxxxxxx
```

The address is saved to `deployed-url.txt`, the claim link to `claim-link.txt`,
and the raw token to `claim-token.txt`.

> If the last line says the URL could not be read, open
> <https://dash.cloudflare.com> → **Workers and Pages** and copy the address
> from there. Your claim token is still in `claim-token.txt`.

---

## 3. Claim the node (do this immediately)

**Deployed with `deploy.cmd`:** open the **claim link** it printed. It is opened
automatically at the end; otherwise open `claim-link.txt`. Until you do,
**nobody can claim the node**, because the link carries a token only you have.
Claiming redeems the token: the server generates a fresh random owner key and
gives it to this browser once, and the token stops working.

**Deployed with the Deploy button:** open the node address and click **Yes, this
is my node**. Until you click, anyone who opens the address could claim it, so
do this right after deployment, before sharing the address. After the click
nobody else can claim the node.

**Back up the owner key** from Settings → Node Admin → Account and backup on the
device you claimed from. It is the only way back in if you lose that browser.

### If you deployed by hand

`deploy.cmd` does this for you. If you ran `npx wrangler deploy` yourself, open
the `*.workers.dev` address it prints and click **Yes, this is my node**.

If you want to hand ownership to one named person instead, set `CLAIM_TOKEN`
before the first open:

```
CLAIM_TOKEN=$(openssl rand -base64 24 | tr '+/' '-_' | tr -d '=')
echo "$CLAIM_TOKEN"
npx wrangler deploy --var "CLAIM_TOKEN:$CLAIM_TOKEN"
```

then have that person open `https://<your-node>/#claim=<that token>` once. Note
the colon in `CLAIM_TOKEN:`; with an equals sign Wrangler creates a variable
with the wrong name. This path is optional; buyers who use the Deploy button or
`deploy.cmd` do not need it.

---

## 4. Make it yours

Open **Settings → Node Admin**. This panel only appears on the device
that claimed the node (or on a device that opened an owner link).

Fill in **Your brand**:

| Field | What it changes |
|---|---|
| Product name | The title, the login heading and the share text |
| Tagline | The line under the heading |
| Footer text | The footer. Leave empty to hide it completely |
| Contact email | Where abuse reports and questions go |
| Privacy policy URL | Linked from the app |
| Terms URL | Linked from the app |

Changes apply immediately. You do **not** redeploy, and nothing written on a
tag has to change.

The same panel shows the node's **security key fingerprint**. Browsers remember
it and refuse to connect if it ever changes, so nobody can quietly swap your
node for a copy. If a genuine redeploy changes it, use **Trust this node again
on this device** on each device you own.

### Back up the owner file first

**Owner backup** lets you download the master seed and owner key as one
encrypted JSON file. Choose a passphrase of at least 8 characters and store the
file away from the device. The seed rebuilds every sticker link; without it you
must rewrite all stickers. The file is protected with PBKDF2-SHA-256 (600,000
rounds); backups made by earlier versions still open.

**On a new phone or after clearing the browser:** open your node and tap
**Node owner? Restore access** under the login form (it appears only on a claimed
node, on a device that is not yet the owner). Choose the backup file, enter the
passphrase, done. You can also copy an **owner link** (Settings → Node Admin → Account and
backup → Copy owner link) on a device that is already the owner, and
open it once on the new device. Treat that link like a password.

**Tapped your own tag on a new phone and see the visitor page?** That is expected:
a browser that holds no owner credential is treated as a visitor, so you will see no
notes. Just under the room title there is a small line, **I'm the owner — restore
access**. Tap it, choose the backup file, enter the passphrase. The page reloads and
you are back in the same room as the owner, with any notes left for you. The line
shows only while the node says you are not the owner, and never on the owner's own
devices.

---

## 5. Create a tag and write it once

In **Settings → Node Admin → NFC tags**, fill in **Tag name**
(optional; you can tap one of the preset chips such as `Front desk` or
`Room 301`) and click **Create a tag**. The name appears in the tag list and in
phone alerts so you can tell your stickers apart; existing tags can be named
later in their **Tag name** field.

You get a link. The server never sees the secret half of it, but your browser
can rebuild it at any time from the master seed — even after a new phone or a
cleared browser, as long as you restored your encrypted owner backup.

```
https://your-node.your-subdomain.workers.dev/#t=AbCdEf12&k=xxxxxxxxxxxxxxxxxxxxxxxx
```

### Write it

**On Android in Chrome:** tap **Write to tag** in the app and hold the phone
against the tag. No other app is needed.

**Otherwise:** install **NFC Tools** (free, iOS and Android) — or any app that
writes NDEF records.

**If you claimed the node on a computer** (for example after `deploy.cmd`),
the phone you write tags with is not the owner yet. Before you write, move the
owner role to that phone: on the computer open Settings → Node Admin → Account and backup →
**Copy owner link**, send the link to yourself, and open it once on the phone
(or restore your Owner Backup there). Treat the link like a password. A phone
that is not the owner can still write a link you copied from the computer, with
NFC Tools.

1. Open NFC Tools → **Write** → **Add a record** → **URL / URI**
2. Paste the link
3. Tap **Write**, then hold the phone against the tag until it confirms
4. Read the tag back with **Other → Read** to verify the URL is correct

There is also a **Show QR code** button, which is useful for a poster or a
counter where a tag is not practical.

Test it before you trust it: lock the phone, wake the screen, and tap the tag
against the **top edge** of the phone.

### Why you never have to rewrite it

The link carries a public tag id plus a secret tag key. The room name and
password are **derived in the browser** from that key and a day index the
server supplies. So:

- everyone who taps the tag on the same day lands in the same room;
- the next day is a fresh room, automatically;
- the server never sees the tag key, the room name, or the password.

Per tag you choose:

| Setting | Meaning |
|---|---|
| **New room every day** | The default. A fresh room each day |
| **New room every week** | A fresh room every 7 days |
| **One room, never rotates** | Classic behavior: one permanent room |
| **How many days a room stays open** | `1` = today's room only (daily rotation). For rotations of a day or longer the number counts rotation periods (this week for weekly). For rotations shorter than a day (for example every 9 hours) the number counts days and is rounded **up**, so it is never stricter than you set. `0` = rooms never expire |
| **Turn off / Turn on** | Disable a tag without deleting it. Written links stop working while it is off |
| **Delete** | Remove the tag for good. Already-written links stop working |

The day boundary uses a **fixed UTC offset** (taken from the device you saved the
tag on) and can be shifted with a rollover hour, so a room does not split in the
middle of your working day. It is not a named timezone and does **not** follow
daylight saving: after the clocks change, the boundary and the opening hours
below sit one hour off from local time until you adjust them.

### Tag rules that decide whether this feels like magic or like a broken product

| Phone | What makes a tap work |
|---|---|
| iPhone XS / XR and newer | Screen must be **awake**. A sleeping iPhone will not read the tag. Hold it to the top edge, near the camera |
| Android | NFC **enabled** in settings, screen **unlocked** |
| Any phone | Thick metal cases and magnetic mounts block the signal. Remove the case when testing |
| Any phone | The tag must contain a **URL / URI** NDEF record. A raw serial number does nothing |

---

## 5a. Table bottle and opening hours

Guests see **Settings → Table bottle** when they arrive through a tag. The
note is encrypted on their device with the tag key; your Worker stores only
ciphertext, for at most 72 hours. To read a note, open the sticker link in your
own browser and choose Settings → Table bottle → Pick one up. There is no
central inbox in the admin panel. The Worker and Cloudflare cannot read them, so there is
no automatic keyword filtering — use the four controls in the admin panel
(delete one, ban a device hash, pause this table, disable this tag) and opt-in
reports.

In a tag row you can set **opening and closing times** (fixed UTC offset, no automatic daylight saving).
Leave both blank for 24/7. Outside those hours a tap shows a clear message
instead of opening the room. Hotels and 24-hour venues should leave it blank.
Resetting a link increments its version and invalidates the printed sticker;
you must rewrite it.

**Key check.** Tags created or reset with this version also carry a key check:
the node stores only a hash of a proof derived from the key in the link, so
knowing a tag's short id alone is not enough to take a seat in its room. Older
tags keep working exactly as before (the admin panel marks them "older tag").
They gain the key check the next time you press **Reset link** and rewrite the
sticker. Nothing is changed automatically, because the node cannot confirm that
the key on a printed sticker matches the one it would compute.

---

## 6. How a second person joins

They tap the same tag. The room fills in automatically and the chat opens.

Both phones must be on the **same node** (the same `workers.dev` URL). Nothing
is installed on their phone and they never see a Cloudflare page.

---

## 6a. Message in a bottle (crosses buyer nodes)

A bottle is a note packed into a link instead of a server:

```
https://your-node.your-subdomain.workers.dev/#b=b1.xxxxxxxx
```

Everything after `#` stays in the browser and is **never sent to any server**,
so it never appears in anyone's logs. Because every buyer runs the same build,
a bottle written on one node opens on any other node. The "sea" is wherever you
share links — a group chat, a forum, a Discord channel, a QR code on a poster.

**To throw one:** open **Settings → Message in a bottle → Write a bottle**,
write up to 500 characters (add your name if you like), and tap **Throw into
the sea**. Share the link that appears. On a phone, **Share the link** opens the
system share sheet; on a desktop it copies to the clipboard.

**To pick one up:** just open the link. The bottle appears immediately — no
room, no login, no app. You can add a line and throw it back, so a bottle grows
as it travels, or write your own. The last 20 bottles you opened are saved on
your device only and can be re-opened from the same settings block.

**Bottles are public.** The text is inside the link, so anyone who has the link
can read it. The app says this plainly. Never put secrets in a bottle. There is
no moderation service and no way to recall a link once it has been shared.

---

## 7. Classic rooms (no tag)

You can still create a room by hand from the login form: a room name and a
password of up to 15 characters each. Open **Settings → Node Admin**, scroll to the
folded **Classic room link** block and copy the classic link:

```
https://your-node.your-subdomain.workers.dev/#room=myroom&pwd=K7mq2Zt
```

**Why the link looks like that:** everything after `#` stays inside the browser.
`room` and `pwd` are never sent to the server, so your password cannot leak from
the node. Do not move those values into a `?query=`, which *would* be sent.

For a classic room, **the password is the only thing between a stranger and
your conversation**, and it is short by design. Use random characters, not
`1234` or a birthday. A tag-derived room does not have this problem: its
password is a 256-bit value derived from the tag key.

**Changing a display name:** a tag link can omit `name`, in which case each
visitor joins as a randomly generated `Guest_XXXX`. After entering the room,
open **Settings → Your profile → Display name**, enter the name you want and
tap **Save**. Everyone already in the room sees the new name immediately —
there is no need to reconnect or re-tap the tag.

---

## 8. Optional: lock the tag against rewriting

NTAG21x tags support a 32-bit password (`PWD`) and a `PACK` byte. Enable it with
a proper writer (NFC Tools' Pro features, or NXP's TagWriter) so a passer-by
cannot silently overwrite your tag with their own link.

Be aware of what this does and does not buy you:

- It stops casual **re-writing and cloning** of the tag.
- It does **not** make the tag unreadable to a determined person with a
  dedicated reader. Physical possession remains the real security boundary.
- Write down the tag password. A locked tag you cannot authenticate is scrap.

---

## 9. Optional: alerts and restrictions

In <https://dash.cloudflare.com> → Workers and Pages → your worker →
**Settings → Variables**, add:

| Name | Value | Effect |
|---|---|---|
| `ALLOWED_ROOMS` | `myroom,work` | Comma-separated room names. Anything else is refused and disconnected. Tag-derived rooms are not affected |
| `NOTIFY_WEBHOOK_URL` | `https://ntfy.sh/your-topic` | Fallback webhook for alerts. You no longer have to set this by hand — use **Node Admin → Message alerts** instead. If both are present, the admin setting wins |
| `REPORT_WEBHOOK_URL` | `https://...` | POSTs when a visitor reports a room. Carries the room hash, a coarse caller hash and a timestamp — never message content |

If you do set variables here, redeploy or wait for the worker to pick them up.

### Message alerts — setup for owners (recommended)

When nobody is in the room, a visitor can leave an encrypted text note that
stays on the node for up to 7 days. To get a **phone alert the moment a note is
left**, you do **not** need to touch the Cloudflare dashboard:

1. Open your node in a browser on the device that claimed it, and open
   **Settings → Node Admin → Message alerts**. The card has a 4-step guide
   (install ntfy, subscribe, paste the link, test) and a **Generate a random
   topic** button that fills in a hard-to-guess ntfy link for you.
2. Pick a notification service and copy its **https** webhook link:
   - **ntfy (no account, Android + iPhone + desktop — recommended):** install
     the free [ntfy](https://ntfy.sh/) app, pick a long random topic name such
     as `https://ntfy.sh/mytaxi-8f3k2q`, and subscribe to that topic in the app.
   - **Bark (iPhone):** install [Bark](https://bark.day.app/), copy your
     device's push URL (for example `https://api.day.app/YourDeviceKey`).
   - **Discord:** in a server you own, **Server Settings → Integrations →
     Webhooks → New Webhook**, copy the webhook URL.
   - **Slack:** paste its Incoming Webhook URL.
   - **Self-hosted ntfy:** paste your `https://<your-host>/<topic>` URL. If the
     hostname does not contain `ntfy` (for example
     `https://alerts.example.com/mytaxi-8f3k2q`), append `?format=ntfy`
     (`&format=ntfy` if the URL already has query parameters) so the node uses
     ntfy's plain-text publish format.
3. Paste the link into **Webhook link (https only)** and press **Save**.
4. Press **Send test notification**. A test alert should appear on your phone
   within seconds. If it does not, check the link and try again — the button
   tells you whether the server accepted the delivery.
5. To turn alerts off later, clear the field and press **Save**.

Security and privacy details: only the node owner can read or change this
setting (the server checks your owner secret on every request); only `https://`
links with a public hostname are accepted. **The alert link is stored only on
your own node; the notification body is sent to the alert service you choose
(ntfy.sh, Bark, Discord, etc.), so handle it under that service's privacy
policy.** Alerts contain **only the sticker name** (or a short room-hash prefix
for legacy unnamed stickers) and a generic sentence — never the room password,
never the decrypted note text. Messages are end-to-end encrypted and the server
cannot read them, so an alert can never include message content. Alert wording
follows the interface language selected when you saved the link (English,
Chinese, Spanish, French or German).

To make alerts say which sticker was used, give each tag a name when you create
it (or pick one of the preset chips), for example `Room 301` or `Luggage`.
**Leaving the field blank auto-numbers the sticker** (`Sticker 1`, `Sticker 2`…),
so you can still tell your stickers apart without typing a name. In English,
alerts read `Luggage — Someone left a message` with the title
`New message — Luggage`. Older tags with the placeholder name `My tag` fall
back to a hash like `Someone left a message in room #a1b2c3d4` — that
`#a1b2c3d4` is the first 8 characters of the room hash derived from that
sticker's key and current period, so naming (or auto-numbering) the sticker is
the readable way to tell your tags apart.

Delivery cadence:

- **Offline-message alerts:** at most once per room every **1 minute**, so two
  notes left in quick succession (for example "I'm around the corner" then
  "I moved") both reach you.
- **Tap alerts** (someone opens a room): at most once per room every
  **10 minutes**, so a refresh or a second visitor does not spam you.

### Tap alerts and the webhook format

Tap alerts fire when a **new member joins any room** — for example a customer
at the front desk while you are briefly away. Both tap alerts and message
alerts use the same webhook and the same JSON shape:

```json
{
  "content": "Room 301 — Someone left a message",
  "text": "Room 301 — Someone left a message",
  "body": "Room 301 — Someone left a message",
  "message": "Room 301 — Someone left a message",
  "title": "New message — Room 301"
}
```

For a legacy unnamed tag (or a classic room with no tag), `content` falls back to
`Someone left a message in room #a1b2c3d4` and `title` to
`New message left for you`. `#a1b2c3d4` is a room-hash prefix, not a sticker
name — name your tags (or leave them blank to auto-number) in Node Admin to see
readable names in alerts.

Discord reads `content`, Slack reads `text`, and Bark reads `body` and `title`.
**ntfy's publish API posts plain text to `POST /<topic>` with the title in a
`Title` header; sending JSON to `/<topic>` shows the raw JSON as the message
text rather than parsing `message` / `title`.** The node therefore sends plain
text plus a `Title` header for `ntfy.sh`, for self-hosted hostnames containing
`ntfy`, and for any URL with `format=ntfy`. Telegram's Bot API requires a
`chat_id`, so a bare bot URL does not work directly — use a forwarder if you
want Telegram.

### Offline messages need an 8-character password

An offline note is encrypted with a key derived from the room password and
stored for up to 7 days. With a short password (for example `12`), anyone who
knows the room name could guess the password in seconds and decrypt the note.
That is why leaving an offline message requires **at least 8 characters**. The
login form warns while you type a short password (`8+ chars for offline
messages`), though short passwords still work for live chat.

**If you are a visitor:** type your message in the chat so the people currently
in the room can see it. Do **not** leave and re-enter with a new password —
under this protocol a different password opens a **different room**, so the
owner in the original room would never receive your note. The owner needs to
recreate the room with an 8+ character password to enable offline notes.

**If you are the node owner:** you do not need to delete the old room. Recreate
it with an 8+ character password and rewrite the NFC sticker(s) that point to it.

**NFC tag rooms** derive a 43-character password automatically from the tag key,
so they always satisfy this rule; buyers tapping stickers never hit it. Only
classic rooms (`#room=&pwd=`) with a manually typed short password are affected.

---

## 10. What you are responsible for

Once deployed, the node runs on your account and under your name. Whoever
operates a service is the one who answers for how it is used.

- Publish your own **terms**, **privacy policy** and a **contact address** in
  the admin panel. Visitors see them in the app.
- Decide who may use the node and what for, and write it down. Starter
  templates are in [`docs/ACCEPTABLE-USE.md`](docs/ACCEPTABLE-USE.md) and
  [`docs/PRIVACY-POLICY.md`](docs/PRIVACY-POLICY.md) — **adapt them, do not
  ship them unchanged.**
- Visitors can report a room from **Settings → Report a problem**. A report
  carries the room hash, the time, a fixed reason and a coarse caller hash. The
  node cannot read messages, so a report cannot contain any by itself. Only if
  you switch on **Let reporters attach the exact text** (off by default) can a
  reporter choose to attach text, and that text is then stored in readable form.
  Do not promise users that a report can never contain text unless that switch
  stays off.
- If something goes wrong, **Emergency shut-off** in the admin panel
  disconnects everyone at once and refuses new connections until you turn it
  back on.

> Nothing here is legal advice. The laws that apply to you depend on where you
> and your visitors are. If you are running this for customers or the public,
> ask a lawyer what you need.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `deploy.cmd` says Node.js was not found | Install Node.js LTS from nodejs.org, then run it again |
| It says a `workers.dev` subdomain is needed | One-time setup: dashboard → Workers and Pages → Set up a subdomain, then run it again |
| You redeployed and your variables vanished | Check that `keep_vars = true` is still in `wrangler.toml`. Re-add the variables in the dashboard |
| Deploy stops with a login error | Run `deploy.cmd` again and complete the browser login. Nothing is half-written |
| Deploy succeeds but no URL is printed | Copy the address manually from the Cloudflare dashboard and open it. With `deploy.cmd` your token is still in `claim-token.txt`; with the Deploy button click **Yes, this is my node** |
| "This node cannot be claimed" | The node was already claimed, a `CLAIM_TOKEN` was set and the wrong token was supplied, or the node was reset and needs a new `CLAIM_TOKEN` (see "Lost your owner access?"). If you did not claim it yourself, restore your Owner backup or take the node back as described there |
| Tapping the tag does nothing | NFC is off, the screen is asleep, a thick case is in the way, or the tag holds no URI record |
| "This tag is not registered on this node" | The tag id is unknown to this node, or the tag was deleted. Create a new tag and rewrite |
| "This tag has been switched off" | The tag is disabled in the admin panel. Turn it back on |
| "This tag link has expired" | The room is older than the validity you set. Tap again, or raise the number of days on that tag |
| "This node has been switched off" | The owner used the emergency shut-off. Turn it back on in the admin panel |
| "The node security key changed" | The node's key differs from the one this browser remembers. If you are the owner and just redeployed, accept the new key in the admin panel. If you are not, do not continue |
| "This node does not allow that room" | The node has an allow-list (`ALLOWED_ROOMS`) and the room is not on it |
| "This tag link is not valid" | The room name or password on the tag is longer than 15 characters. Shorten it and rewrite the tag |
| "Could not join — check the link on your tag" | The link on the tag is truncated. Rewrite it |
| "Files are limited to … per transfer" | The cap depends on room size, because every recipient receives a copy: about 25 MB for 1–2 recipients, about 10 MB for 5, about 3.5 MB for 14 (up to 100 files). Send big files in parts, or share them another way |
| "File not sent" | The connection dropped while sending, or the room grew mid-transfer. Check the connection and send again. The card shows **Failed** |
| A file card says **Incomplete** | The sender stopped or lost connection and nothing arrived for five minutes. Ask them to send it again |
| The room loads but is empty | The other person has not tapped yet, or they are on a different node URL |
| Someone joined but messages never arrive | One side is on a network that blocks WebSockets (rare corporate Wi-Fi). Try mobile data |
| No message or tap alert arrived | No webhook is saved under **Node Admin → Message alerts** (or `NOTIFY_WEBHOOK_URL`), the webhook service rejected the POST, or the same room was already alerted within the last 1 minute (messages) / 10 minutes (taps). Press **Send test notification** to check delivery |
| "This room's password is too short to leave an encrypted message" | Visitor: type your message in the chat for people currently in the room; do not switch to a new password, which opens a new room the owner is not in. Owner: recreate the room with an 8+ character password and rewrite the sticker; nothing needs to be deleted. NFC tag rooms are unaffected |

---

## What the server can and cannot see

- **Cannot see:** message contents, the room password, the tag key, or even the
  room name in readable form. The room travels as a SHA-256 hash.
- **Can see:** that some client connected, how many clients are in a room
  (as hashes), and rough message timing and size.
- **Does store:** room settings, the tag registry, your branding, abuse reports
  (a fixed reason; text from the reporter is stored only if you switched on "Let reporters attach the exact text", which is off by default), encrypted notes
  left for later, and encrypted table bottles for up to 72 hours. Live chat
  messages are never stored.
- **Owner can read:** table bottles in their own browser, because the owner
  holds the tag key. Do not describe this product as invisible to the owner.

The shared key is derived from an ECDH exchange **combined with** your room
password. Even if the server tried to substitute keys in the middle, it does
not know the password and cannot derive the final key.

All messages use **ChaCha20-Poly1305 (RFC 8439) authenticated encryption** with
a fresh nonce per message. A packet that has been altered in transit, or that
was not produced with the right key, is dropped rather than processed.

---

## Owner controls and notes for later

**Strangers cannot create rooms.** A fresh node cannot be claimed without the
one-time token, and after that only your device (or an owner link) can create
rooms. Someone who finds the web address can open the page, but gets "This tag
is not set up on this node". Guests who tap your tag go straight in.

**Who is the owner?** The server checks a secret kept on your device, so a name
like "Owner" gives nothing. To restore owner powers on another device, copy the
**owner link / owner credential** from **Settings → Node Admin → Account and backup**. Keep it private —
it is not part of the sticker link.
Opening your own tag on the same device also keeps you the owner.

**Room controls (Settings, owner only)**

| Control | What it does |
|---|---|
| Block members from sharing | Hides the Share button for everyone else. Anyone who already has the link can still use it. |
| Room lifetime | Any number of hours from 0 to 8760 (default: 0, never). After everyone has left, the link stops working once the time is up. You can always get back in. |
| Close room | Disconnects everyone now. The link stays closed until you open the room again. |

A link cannot be taken back from someone who has already seen it. To cut someone
off for good, delete the tag (or turn it off) and create a new one.

**Auto sign-out.** Everyone can pick 15, 30 or 60 minutes (default 30) in
Settings → Privacy. After that long with no activity the app leaves every room
and clears the chat from memory.

**Notes for later.** If you are alone in a room, a text message you send is
encrypted in your browser and held by your Worker for up to 7 days (20 notes,
1000 characters each). Only the node owner receives it, when they next join;
reading it does not delete it, so a refresh or a second device still shows it.
It stays until the owner taps "Delete" next to it, or it expires. When the box
holds 20 notes, new notes are refused (the visitor sees "mailbox full" and the
owner gets one alert) until the owner deletes some. A visitor sees "left for
later" only after the server confirms it stored the note; on a timeout or a
refusal it says "not saved". It needs a room password of at least 8 characters.
Photos and files are live only. The server can see that a note exists and how
big it is, not what it says. A note that cannot be decrypted is never deleted;
it is kept until it expires.

**Notes from earlier days.** A sticker that rotates its room every day keeps
yesterday's visitors in yesterday's room. When the owner opens the sticker, the
notes left in the other rooms of the past 7 days (up to 100 at a time) are
fetched too, marked with their date, and deleted the same way, with "Delete". Only
the sticker you opened is searched.

**After a "Reset link".** Resetting stops the old link from working, but it does not
throw away what visitors already left under it. For the next 7 days those notes are
shown to you when you open the new link, marked "Left for you under an earlier link
of this sticker", and deleted the same way. Reading them needs your master seed, so
open the sticker on a device that has your owner backup restored; on a device with
only an owner link they are reported as unreadable and stay on the server. Only the
last 10 link versions are searched. If you want the old notes gone too, use **Reset
and delete old notes** instead: it does the same reset and also deletes every note
left under the old link, which cannot be undone.

**Doorbell and shared stickers.** Each sticker has a "Who visitors can see" setting
(under "More settings"):

- **Doorbell** (the default for new stickers, recommended): a visitor sees only the
  owner, and cannot see or reach anyone else who scanned at the same time; what they
  write can only be read by the owner. The owner sees every visitor. With one visitor
  the reply goes to them automatically; with two or more there is no default and
  you tap a name in the member list first, so a reply is never sent to everyone.
- **Shared** (stickers sold before this setting stay on it): everyone in the room
  sees everyone, exactly as before.
- Changing it applies at once to people already in the room. In a doorbell room a
  visitor's message becomes a note when the owner is offline and goes straight to
  the owner while the owner is online; if the owner drops offline at the instant a message
  is sent, it is turned into a note instead of being lost.
- In a doorbell room, pictures and files reach the owner only while the owner is online
  (they cannot be left as notes).

**Lost your owner access?** First restore your encrypted Owner backup: open the
node and tap **Node owner? Restore access** under the login form (or use Node
administration → Owner backup → Restore from backup if you are already inside).
That brings back both your admin access and your tag links.

If you have no backup, you can take the node back from the Cloudflare
dashboard: open your Worker → Settings → Variables and set **both** a new
`CLAIM_TOKEN` (at least 20 random letters and digits) **and** a new
`RESET_OWNER` value, then deploy. The node becomes unclaimed again; open
`https://<your-node>/#claim=<that token>`. A reset node never falls back to
"first visitor wins", so a stranger cannot take it while you do this. If you
deploy with `deploy.cmd`, delete the old `claim-token.txt` first so you do not
confuse it with the new token. A claim token only works once, so an old one
never works again. Tags written with a master seed you no longer have cannot be
recovered — this is why the backup matters.

**A busy venue on one Wi-Fi.** Each network address may hold 60 simultaneous
connections. If many guests share one public address (a cafe, a trade show),
set the variable `MAX_CONN_PER_IP` (10 to 250) in the Cloudflare dashboard under
Variables and deploy again. The node as a whole still stops at 300 connections.

---

## Credits and license

Built on **NodeCrypt** — <https://github.com/shuaiplus/nodecrypt>, ISC license.
This kit adds the NFC tap-link layer, stable rotating tag links, the buyer
admin panel, message in a bottle, the deploy script and the packaging around it.
The upstream license and attribution are kept in `LICENSE`.

Nothing here is a promise of anonymity. It is a small, honest, self-hosted
private channel that costs nothing to run and needs no app to use.
