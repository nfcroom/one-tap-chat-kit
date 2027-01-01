# Privacy policy — TEMPLATE

> **This is a starting point, not a finished policy.**
> Replace every `[BRACKETED]` placeholder, delete anything that does not apply,
> and have a lawyer check the result if you run this for customers or the
> public. Nothing in this file is legal advice.

## Who runs this service

`[PRODUCT NAME]` is operated by `[YOUR NAME OR COMPANY]`, `[YOUR ADDRESS OR
JURISDICTION]`. Contact: `[YOUR EMAIL]`.

## What the service does

It lets people open a private chat room by tapping an NFC tag or opening a
link, and exchange end-to-end encrypted messages with whoever else is in that
room.

## What the server can and cannot see

**Cannot see, by design:**

- the room name and room password — they stay in the `#` fragment of the link,
  which browsers never send to a server;
- the content of any message — it is encrypted on the sender's device and
  decrypted on the recipient's device;
- the key that a tag carries, and therefore the rooms derived from it.

**Does process, because it has to in order to work:**

- the room identifier, which is a one-way hash derived from the room name;
- when someone is connected, so it can deliver messages and show who is present;
- the network address of the connection, held in memory only, for rate limiting;
- an encrypted note left for a later visitor, kept until the node owner deletes it
  or it expires (up to 7 days by default); reading it does not delete it. The
  server cannot decrypt it;
- an abuse report, if a visitor sends one: the room identifier, the time, a
  fixed reason code and a coarse hash of the network address;
- a table bottle: encrypted text and a coarse hashed network address (for rate
  limiting), kept for at most 72 hours. The server
  cannot decrypt it. The table owner, who holds the tag key, can read and delete
  it in their own browser.

**One explicit exception, off by default:** if the node owner switches on
“Let reporters attach the exact text” (Node Admin → Security) and a reporter then
ticks “attach the exact text”, the text they type is stored in clear text with
their report. With the switch off, the node refuses to store any text. This is
the only place where readable message content can reach the Worker.

- short-lived rate-limit counters, keyed by a coarse hash of the network address
  (never the address itself), kept for the time window they count (one minute
  up to one day) and removed by the periodic cleanup.

`[CONFIRM THE LIST ABOVE MATCHES HOW YOU HAVE CONFIGURED YOUR NODE. IF YOU SET
NOTIFY_WEBHOOK_URL, SAY WHERE IT POINTS: IT RECEIVES THE FIRST 8 CHARACTERS OF A
ROOM HASH EACH TIME SOMEONE JOINS. IF YOU SET REPORT_WEBHOOK_URL, SAY WHERE IT
POINTS: IT RECEIVES THE ROOM HASH, A COARSE CALLER HASH AND A TIMESTAMP. NAME THE
SERVICE THAT RECEIVES THEM.]`

## Third parties

The node runs on `[Cloudflare, or name your provider]`. Their own privacy terms
apply to the infrastructure. `[ADD ANY OTHER PROCESSOR YOU USE, FOR EXAMPLE AN
EMAIL PROVIDER FOR THE CONTACT ADDRESS]`

No analytics, advertising, or tracking scripts run in the app.

## How long data is kept

| Data | Kept for |
| --- | --- |
| Room settings (lifetime, owner flag) | Until the room is closed or the node is deleted |
| Encrypted note left for later | Until the node owner deletes it, or up to 7 days |
| Encrypted table bottle | 72 hours, swept by a 6-hour cleanup alarm |
| Abuse reports (and any attached text) | `[STATE YOUR RETENTION, e.g. 90 days]` |
| Connection addresses | In memory only, for the duration of the connection |
| Rate-limit counters (coarse hash of the address) | At most one day (usually a minute or a few minutes), then deleted by the cleanup alarm |

## Your rights

Depending on where you live, you may have the right to access, correct, delete,
or object to the processing of your personal data, and to complain to a
supervisory authority. Write to `[YOUR EMAIL]`.

`[IF YOU HAVE A DATA PROTECTION OFFICER OR AN EU REPRESENTATIVE, NAME THEM HERE]`

## Children

`[STATE WHETHER THE SERVICE IS INTENDED FOR MINORS AND ANY AGE LIMIT]`

## Changes

The version in force is the one published at `[URL OF THIS PAGE]`. `[STATE HOW
VISITORS ARE TOLD ABOUT CHANGES]`

Last updated: `[DATE]`.
