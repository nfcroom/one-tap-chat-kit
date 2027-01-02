import {
	generateClientId, encryptMessage, decryptMessage, logEvent,
	isString, isObject, isArray, getTime, sha256Hex, safeEqual, randomId
} from './utils.js';
import {
	LIMITS, sanitizeTagInput, currentDayIndex, isDayIndexValid, validPeriods,
	tagRoomName, isTagOpen, DEFAULT_BRAND, sanitizeBrand, perIpConnLimit
} from './config.js';
import { createLimiter, admit, utf8Length } from './limiter.js';

// A self-hosted, end-to-end encrypted chat node.
//
// What changed in this revision, and why:
//   - Transport is ChaCha20-Poly1305 (see utils.js); unauthenticated packets
//     are dropped instead of being parsed.
//   - Rooms can be created only by the node owner. A node is claimed once:
//     deploy.cmd generates a one-time claim token, and a node deployed with the
//     Deploy button (nothing typed) is claimed by one explicit click on the
//     first open. Until it is claimed no room can be made.
//   - Stable NFC tags: a tag holds a public id plus a secret key, and the room
//     is derived per day. The tag is written once and never rewritten, while the
//     room still rotates.
//   - Abuse handling that does not require reading anyone's messages: reports
//     carry metadata only, and the owner has a kill switch.
//   - A small admin API for branding, tags, reports and the kill switch.

// Tap alerts are throttled per room; offline-message alerts much less, because
// a second note in a parking/moving-car situation must never be swallowed.
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
const MAIL_NOTIFY_COOLDOWN_MS = 60 * 1000;
const MAIL_FULL_NOTIFY_COOLDOWN_MS = 60 * 60 * 1000;

// One webhook payload that Discord (content), Slack (text) and Bark (body/title)
// all understand. Never includes a password or message plaintext. ntfy's
// POST /<topic> publish API treats the raw body as plain text (JSON parsing
// only happens at POST / with a "topic" field), so ntfy links are sent plain
// text with a Title header instead — see isNtfyWebhook below.
function notifyPayload(text, title) {
	return { content: text, text, body: text, message: text, title };
}

function parseNotifyUrl(raw) {
	const s = String(raw == null ? '' : raw).trim();
	if (!s) return '';
	if (s.length > 512) return null;
	let u;
	try { u = new URL(s); } catch (e) { return null; }
	if (u.protocol !== 'https:' || u.username || u.password) return null;
	if (isInternalHost(u.hostname)) return null;
	return u.toString();
}

// Hosts an alert must never be sent to: this machine, private and shared
// address space, link-local, multicast, reserved, and names that only mean
// something inside a network. The URL parser has already turned decimal, hex and
// octal IPv4 spellings (2130706433, 0x7f.1) into dotted form, so one check covers
// them. A public DNS name that *resolves* to a private address cannot be seen
// here; Cloudflare Workers also cannot reach a buyer's own network, so this is a
// second line of defence, not the only one.
const INTERNAL_SUFFIXES = ['localhost', 'local', 'internal', 'lan', 'home', 'home.arpa', 'localdomain', 'corp', 'intranet', 'private'];

function isPrivateIPv4(a, b, c) {
	return a === 0 || a === 10 || a === 127 || a >= 224 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0 && c === 0) ||
		(a === 198 && (b === 18 || b === 19));
}

function expandIPv6(h) {
	// h has no brackets. Returns 8 numbers or null.
	let s = h.split('%')[0];
	let tail = [];
	const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (v4) {
		const o = v4.slice(1).map(Number);
		if (o.some((n) => n > 255)) return null;
		s = s.slice(0, v4.index) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
	}
	const halves = s.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	let groups;
	if (halves.length === 2) {
		const missing = 8 - head.length - tail.length;
		if (missing < 0) return null;
		groups = head.concat(Array(missing).fill('0'), tail);
	} else groups = head;
	if (groups.length !== 8) return null;
	const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
	return nums.some(Number.isNaN) ? null : nums;
}

function isInternalHost(hostname) {
	const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
	if (!h) return true;
	if (h.startsWith('[') && h.endsWith(']')) {
		const g = expandIPv6(h.slice(1, -1));
		if (!g) return true;                                   // cannot read it: refuse
		const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
		const embedded = (hi, lo) => isPrivateIPv4(hi >> 8, hi & 255, lo >> 8);
		if (g.every((x) => x === 0)) return true;              // ::
		if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true;   // ::1
		if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return embedded(g6, g7);   // ::ffff:a.b.c.d
		if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;                   // ::a.b.c.d (deprecated)
		if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded(g6, g7); // NAT64
		if (g0 === 0x2002) return embedded(g1, g2);            // 6to4 carries an IPv4 address
		if ((g0 & 0xfe00) === 0xfc00) return true;             // fc00::/7 unique local
		if ((g0 & 0xffc0) === 0xfe80) return true;             // fe80::/10 link-local
		if ((g0 & 0xff00) === 0xff00) return true;             // multicast
		if (g0 === 0x2001 && g1 === 0x0db8) return true;       // documentation
		return false;
	}
	const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (v4) {
		const o = v4.slice(1).map(Number);
		if (o.some((n) => n > 255)) return true;
		return isPrivateIPv4(o[0], o[1], o[2]);
	}
	if (!h.includes('.')) return true;                         // "intranet", "nas": a name only a LAN knows
	return INTERNAL_SUFFIXES.some((suffix) => h === suffix || h.endsWith('.' + suffix));
}

function isNtfyWebhook(u) {
	const h = u.hostname.toLowerCase();
	if (h === 'ntfy.sh' || h.endsWith('.ntfy.sh')) return true;
	// Explicit opt-in for any self-hosted ntfy whose domain does not say "ntfy".
	if (u.searchParams.get('format') === 'ntfy') return true;
	// Common self-hosted naming: ntfy.example.com, my-ntfy.example.net, ntfy01.*
	return h.split('.').some(label =>
		label === 'ntfy' || label.startsWith('ntfy-') || label.endsWith('-ntfy'));
}

const NOTIFY_TIMEOUT_MS = 5000;

async function sendNotify(hookUrl, text, title) {
	const u = new URL(hookUrl);
	// HTTP header values must be Latin-1 (ByteString): a Chinese tag name or an
	// em dash in "Title" makes fetch/Headers throw, and the alert is lost.
	// So the ntfy Title is fixed ASCII and the full wording travels in the body.
	const init = isNtfyWebhook(u)
		? { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: 'NFC chat' }, body: title && title !== text ? `${title}\n${text}` : text }
		: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(notifyPayload(text, title)) };
	// An alert goes to the one address the owner saved: a redirect (to somewhere
	// the owner never typed) is an error, and a slow endpoint cannot hold a Worker
	// request open for long.
	init.redirect = 'error';
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), NOTIFY_TIMEOUT_MS);
	init.signal = ctrl.signal;
	try {
		const res = await fetch(hookUrl, init);
		try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel(); } catch (e) { /* nothing to free */ }
		return { ok: res.ok, status: res.status };
	} finally {
		clearTimeout(timer);
	}
}

// Alerts follow the language the owner had selected when they saved the link.
// Only generic text plus the sticker label; never a message password or body.
const NOTIFY_COPY = {
	en: {
		mail: (l, h) => l ? `${l} — Someone left a message` : `Someone left a message in room #${h}`,
		tap: (l, h) => l ? `${l} — Someone tapped your NFC tag` : `Someone tapped your NFC tag, room #${h}`,
		mailTitle: (l) => l ? `New message — ${l}` : 'New message left for you',
		full: (l, h) => l ? `${l} — Your message box is full, visitors cannot leave more. Delete some notes.` : `Your message box is full (room #${h}), visitors cannot leave more. Delete some notes.`,
		fullTitle: (l) => l ? `Message box full — ${l}` : 'Message box full',
		tapTitle: (l) => l ? `NFC tap — ${l}` : 'Someone tapped your NFC tag',
		test: ['Test notification — message alerts are working on your node.', 'Message alert test']
	},
	zh: {
		mail: (l, h) => l ? `「${l}」有人给你留了离线留言` : `有人给你留了离线留言（房间 #${h}）`,
		tap: (l, h) => l ? `「${l}」有人碰了你的 NFC 贴纸` : `有人碰了你的 NFC 贴纸（房间 #${h}）`,
		mailTitle: (l) => l ? `新留言 — ${l}` : '你有新的离线留言',
		full: (l, h) => l ? `「${l}」留言信箱已满，访客无法再留言，请清理旧留言` : `留言信箱已满（房间 #${h}），访客无法再留言，请清理旧留言`,
		fullTitle: (l) => l ? `信箱已满 — ${l}` : '留言信箱已满',
		tapTitle: (l) => l ? `NFC 触碰 — ${l}` : '有人碰了你的 NFC 贴纸',
		test: ['测试通知：留言提醒已配置成功。', '留言提醒测试']
	},
	es: {
		mail: (l, h) => l ? `${l} — Alguien dejó un mensaje` : `Alguien dejó un mensaje en la sala #${h}`,
		tap: (l, h) => l ? `${l} — Alguien tocó tu etiqueta NFC` : `Alguien tocó tu etiqueta NFC, sala #${h}`,
		mailTitle: (l) => l ? `Nuevo mensaje — ${l}` : 'Nuevo mensaje recibido',
		full: (l, h) => l ? `${l} — Tu buzón está lleno; los visitantes no pueden dejar más. Borra mensajes.` : `Tu buzón está lleno (sala #${h}); los visitantes no pueden dejar más. Borra mensajes.`,
		fullTitle: (l) => l ? `Buzón lleno — ${l}` : 'Buzón lleno',
		tapTitle: (l) => l ? `Toque NFC — ${l}` : 'Alguien tocó tu etiqueta NFC',
		test: ['Notificación de prueba: los avisos de mensajes funcionan en tu nodo.', 'Prueba de aviso de mensajes']
	},
	fr: {
		mail: (l, h) => l ? `${l} — Quelqu'un a laissé un message` : `Quelqu'un a laissé un message dans le salon #${h}`,
		tap: (l, h) => l ? `${l} — Quelqu'un a touché votre tag NFC` : `Quelqu'un a touché votre tag NFC, salon #${h}`,
		mailTitle: (l) => l ? `Nouveau message — ${l}` : 'Nouveau message pour vous',
		full: (l, h) => l ? `${l} — Votre boîte est pleine ; les visiteurs ne peuvent plus laisser de message. Supprimez des messages.` : `Votre boîte est pleine (salon #${h}) ; les visiteurs ne peuvent plus laisser de message. Supprimez des messages.`,
		fullTitle: (l) => l ? `Boîte pleine — ${l}` : 'Boîte de messages pleine',
		tapTitle: (l) => l ? `Toucher NFC — ${l}` : "Quelqu'un a touché votre tag NFC",
		test: ["Notification de test : les alertes de messages fonctionnent sur votre nœud.", "Test d'alerte de message"]
	},
	de: {
		mail: (l, h) => l ? `${l} — Jemand hat eine Nachricht hinterlassen` : `Jemand hat eine Nachricht im Raum #${h} hinterlassen`,
		tap: (l, h) => l ? `${l} — Jemand hat Ihr NFC-Tag berührt` : `Jemand hat Ihr NFC-Tag berührt, Raum #${h}`,
		mailTitle: (l) => l ? `Neue Nachricht — ${l}` : 'Neue Nachricht für Sie',
		full: (l, h) => l ? `${l} — Ihr Postfach ist voll; Besucher können nichts mehr hinterlassen. Bitte Nachrichten löschen.` : `Ihr Postfach ist voll (Raum #${h}); Besucher können nichts mehr hinterlassen. Bitte Nachrichten löschen.`,
		fullTitle: (l) => l ? `Postfach voll — ${l}` : 'Postfach voll',
		tapTitle: (l) => l ? `NFC-Tag — ${l}` : 'Jemand hat Ihr NFC-Tag berührt',
		test: ['Testbenachrichtigung: Nachrichtenmeldungen funktionieren auf Ihrem Knoten.', 'Test einer Nachrichtenmeldung']
	}
};

function resolveNotifyCopy(node, env) {
	const chosen = (node && node.notifyLang) || (env && env.NOTIFY_LANG) || 'en';
	return NOTIFY_COPY[chosen] || NOTIFY_COPY.en;
}

// Abuse limits. A node is single-tenant and small, so these are generous for
// real use but stop a stranger from burning the free Cloudflare quota.
const TAG_PROOF_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// The key-possession proof is never returned: the admin panel only learns
// whether a tag has one.
function adminTagView(tag) {
	const { proofHash, ...rest } = tag || {};
	return Object.assign(rest, { proofSet: !!proofHash, policy: tagPolicy(tag) });
}

// A tag without a policy field is shared: tags written before the field existed
// must behave exactly as before.
function tagPolicy(tag) {
	return tag && tag.policy === 'doorbell' ? 'doorbell' : 'shared';
}

// A tag's proof is derived by the owner's browser from the tag key. The Worker
// keeps only its SHA-256, so it can check a joiner without ever learning the key.
function applyTagProof(tag, existing, body) {
	const proof = body && isString(body.proof) && TAG_PROOF_PATTERN.test(body.proof) ? body.proof : '';
	if (proof) {
		tag.proofHash = sha256Hex(proof);
	} else if (existing && existing.proofHash && Number(tag.version) === Number(existing.version)) {
		tag.proofHash = existing.proofHash;           // an edit that does not touch the key keeps it
	} else {
		delete tag.proofHash;                         // new key without a proof: back to the legacy check
	}
	return tag;
}

// How many past rotation periods the room-hash backstop checks per tag. The
// `rh:` index below makes hashes that were actually used in a tag join O(1) to
// resolve; this bounded scan only covers freshly derived, never-used hashes.
// Capping at 60 keeps even 10 permanent rotating tags under 600 hashes/request,
// far from the free Worker's 10 ms CPU limit.
const ROOMHASH_LOOKBACK_MAX = 60;

function tagRoomHashes(tag, nowMs, maxCount = ROOMHASH_LOOKBACK_MAX) {
	const version = Number(tag.version) || 1;
	if (tag.mode === 'fixed') return [sha256Hex(tagRoomName(tag.id, null, version))];
	const current = currentDayIndex(tag, nowMs);
	if (current === null || current < 0) return [];
	const validDays = Number(tag.validDays) || 0;
	// validDays=0 means no expiry; cap the lookback so a join stays cheap.
	const count = Math.max(1, Math.min(
		validDays > 0 ? validPeriods(tag, validDays) : ROOMHASH_LOOKBACK_MAX,
		ROOMHASH_LOOKBACK_MAX,
		maxCount
	));
	const out = [];
	for (let d = current; d >= Math.max(0, current - count + 1); d--) {
		out.push(sha256Hex(tagRoomName(tag.id, d, version)));
	}
	return out;
}

// Remember the current room hash of a tag when it is created or reset, so a
// joiner who omits `t` can be resolved without scanning any hashes.
async function rememberTagRoom(storage, tag) {
	if (!tag || !tag.id) return;
	const hashes = tagRoomHashes(tag, Date.now(), 1);
	if (hashes[0]) await storage.put('rh:' + hashes[0], { t: tag.id });
}

// Find a tag whose room hash matches the channel a joiner asked for. The join
// message normally carries `t` (the tag id), but a caller who knows only the
// room hash could otherwise omit `t` and skip the tag's key-possession proof.
// Binding the hash back to the tag on the server closes that hole. Disabled
// tags are checked too: disabling a sticker must reject its rooms, not make
// them fall through to the ordinary-room path.
async function findProtectedTagByRoomHash(storage, roomHash) {
	const indexed = await storage.get('rh:' + roomHash);
	if (indexed && indexed.t) {
		const tag = await storage.get('tag:' + indexed.t);
		// Legacy tags without a proof still admit everyone while enabled; a
		// disabled tag is always refused.
		if (tag && (tag.proofHash || !tag.enabled)) return { tag, disabled: !tag.enabled };
	}
	const tags = await storage.list({ prefix: 'tag:' });
	const now = Date.now();
	for (const [, tag] of tags) {
		if (!tag || (!tag.proofHash && tag.enabled !== false)) continue;
		if (tagRoomHashes(tag, now).includes(roomHash)) {
			return { tag, disabled: !tag.enabled };
		}
	}
	return null;
}

const MAX_CONN_TOTAL = 300;
const MAX_CHANNELS = 100;

// Offline messages ("mailbox"): ciphertext only. Reading a note does not
// delete it: only the node owner deletes, or it expires after the TTL.
const MAILBOX_MAX = 20;
// The Worker only sees ciphertext. The client allows 1000 characters; the worst
// case after JSON escaping and base64 is about 8.2k, so the limit is 9000
// (test/harden423.test.mjs seals the worst case and checks it fits).
const MAILBOX_MAX_CHARS = 9000;
const MAILBOX_TTL_MS = 7 * 24 * 3600 * 1000;
// Owner-side lookback: notes left in earlier rotation periods of a tag. It is
// bounded by how long a note lives (the TTL) and by 60 periods, and it does NOT
// depend on the tag's validDays: a visitor can no longer join an old room, but
// the owner can still read what was left there until it expires.
const MAILBOX_HISTORY_MAX_PERIODS = 60;
const MAILBOX_HISTORY_MAX_ITEMS = 100;
const MAILBOX_HISTORY_COOLDOWN_MS = 3000;

// "Reset link" raises the tag's version, so the notes left under the old link sit in
// rooms the new link never opens. The owner's browser can still read them (the tag key
// of every version is derived from the owner's master seed, which the backup carries),
// so the Worker lists them too. A version the Worker saw retired more than a note's
// lifetime ago cannot hold a live note, and neither can any version below it.
const MAILBOX_MAX_UNKNOWN_VERSIONS = 200;
const MAILBOX_HISTORY_MAX_PROBES = 300;
const MAILBOX_HISTORY_MAX_LIST = 4000;
const MAILBOX_RETIRED_MARGIN_MS = 3600 * 1000;
const MAILBOX_RETIRED_KEEP = 20;
// Editing a tag's rotation (period, timezone, rollover hour, fixed or not) changes
// which room a given moment maps to, so notes left under the old setting would be
// out of reach. The old setting is kept for as long as such a note can live.
const MAILBOX_ROTATIONS_KEEP = 5;

// Same signature = same room for the same moment.
function rotationSignature(src) {
	if (!src || src.mode === 'fixed' || !Number(src.rotationHours)) return 'fixed';
	return [Number(src.rotationHours), Number(src.tzOffsetMinutes) || 0, Number(src.rotateHour) || 0].join('|');
}

function pruneRotations(list, nowMs) {
	return (Array.isArray(list) ? list : [])
		.filter((r) => r && Number.isFinite(r.until) && nowMs - r.until <= MAILBOX_TTL_MS + MAILBOX_RETIRED_MARGIN_MS)
		.slice(-MAILBOX_ROTATIONS_KEEP);
}

// Called when a tag is edited: keep the setting being replaced if it changes rooms.
function recordRotationChange(tag, existing, nowMs) {
	const kept = pruneRotations(existing.rotations, nowMs);
	if (rotationSignature(existing) !== rotationSignature(tag)) {
		kept.push({
			mode: existing.mode || 'daily',
			rotationHours: Number(existing.rotationHours) || 0,
			tzOffsetMinutes: Number(existing.tzOffsetMinutes) || 0,
			rotateHour: Number(existing.rotateHour) || 0,
			until: nowMs
		});
	}
	const out = kept.slice(-MAILBOX_ROTATIONS_KEEP);
	if (out.length) tag.rotations = out; else delete tag.rotations;
}

// Versions below the current one that may still hold a live note, newest first.
// Unrecorded versions (older tags, or more resets than records kept) are probed,
// up to a bound; `cut` says the bound was hit.
function oldVersionCandidates(tag, nowMs) {
	const cur = Number(tag.version) || 1;
	const known = new Map();
	for (const r of (Array.isArray(tag.retired) ? tag.retired : [])) {
		if (r && Number.isInteger(r.v) && Number.isFinite(r.at)) known.set(r.v, r.at);
	}
	const expired = (at) => nowMs - at > MAILBOX_TTL_MS + MAILBOX_RETIRED_MARGIN_MS;
	let lowest = Infinity;
	for (const v of known.keys()) if (v < lowest) lowest = v;
	// Records are kept newest-first-in, so every version under the lowest record was
	// retired even earlier: if that record is expired, so is everything below it.
	const floorExpired = known.size > 0 && expired(known.get(lowest));
	const versions = [];
	let cut = false;
	for (let w = cur - 1; w >= 1; w--) {
		const at = known.get(w);
		if (at !== undefined) { if (expired(at)) continue; }
		else if (floorExpired && w < lowest) break;
		if (versions.length >= MAILBOX_MAX_UNKNOWN_VERSIONS) { cut = true; break; }
		versions.push(w);
	}
	return { versions, cut };
}

// Rotation days of one setting, newest first, as seen at `at`; [null] for a fixed one.
function eraDays(cfg, at) {
	if (rotationSignature(cfg) === 'fixed') return [null];
	const dayAt = currentDayIndex(cfg, at);
	if (dayAt === null || dayAt === undefined || dayAt < 0) return [];
	const periodMs = Number(cfg.rotationHours) * 3600 * 1000;
	const count = Math.max(1, Math.min(Math.ceil(MAILBOX_TTL_MS / periodMs), MAILBOX_HISTORY_MAX_PERIODS));
	const out = [];
	for (let d = dayAt; d >= Math.max(0, dayAt - count); d--) out.push(d);
	return out;
}

// Every {v, d} (version, rotation period; d is null for a fixed setting) whose room may
// hold a note the owner cannot be given on joining, newest first: earlier periods of the
// current version, every recent period of the versions a reset retired, and the same
// under each rotation setting this tag used within a note's lifetime. The room the
// owner joins is never listed (its notes are delivered on joining). `cut` says a bound
// left some rooms out of the list.
function mailboxHistoryList(tag, nowMs, { includeCurrentVersion = true } = {}) {
	const cur = Number(tag.version) || 1;
	const { versions, cut: versionsCut } = oldVersionCandidates(tag, nowMs);
	const joinedDay = rotationSignature(tag) === 'fixed' ? null : currentDayIndex(tag, nowMs);
	const seen = new Set();
	const list = [];
	let listCut = false;
	const add = (v, d) => {
		if (v === cur && (!includeCurrentVersion || d === joinedDay)) return;
		const k = v + ':' + (d === null ? 'n' : d);
		if (seen.has(k)) return;
		if (list.length >= MAILBOX_HISTORY_MAX_LIST) { listCut = true; return; }
		seen.add(k);
		list.push({ v, d });
	};
	const eras = [{ cfg: tag, at: nowMs }];
	for (const r of pruneRotations(tag.rotations, nowMs).reverse()) {
		eras.push({ cfg: Object.assign({}, tag, { mode: r.mode, rotationHours: r.rotationHours, tzOffsetMinutes: r.tzOffsetMinutes, rotateHour: r.rotateHour }), at: r.until });
	}
	for (const { cfg, at } of eras) {
		const days = eraDays(cfg, at);
		for (const d of days) add(cur, d);
		for (const w of versions) for (const d of days) add(w, d);
	}
	return { list, cut: versionsCut || listCut };
}

// Room lifetime after the last person leaves, in hours. The owner may now pick
// any value in this range instead of four fixed choices.
const TTL_MIN_HOURS = 0;
const TTL_MAX_HOURS = 24 * 365;

// Reports are metadata only; cap how many we keep so storage cannot grow forever.
const REPORT_MAX = 200;
const REPORT_MAX_CHARS = 500;

// Encrypted table bottles. The server stores only ciphertext; the tag key
// needed to read it never leaves the browser of someone who tapped the sticker.
const BOTTLE_TTL_MS = 72 * 3600 * 1000;
const BOTTLE_MAX_PER_TAG = 50;
const BOTTLE_MAX_CIPHER_CHARS = 4096;
const BOTTLE_RL_MS = 30 * 1000;
const BAN_TTL_MS = 7 * 24 * 3600 * 1000;
// The page may open network connections to its own address only. The WebSocket origin is
// written out (wss://this-host) because older Safari does not let 'self' cover a
// WebSocket to the same host; a bare `ws:` / `wss:` would allow any host. The policy is
// set here, per response, and not in a <meta> tag: the page cannot know its own host at
// build time, and two policies would have to agree (the stricter one wins).
function contentSecurityPolicy(url) {
	const socket = (url.protocol === 'https:' ? 'wss://' : 'ws://') + url.host;
	return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' " + socket + "; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
}

const ALARM_INTERVAL_MS = 6 * 3600 * 1000;
// A sweep that stopped because it reached its work limit (so there is more to clean)
// comes back soon; one that failed waits the normal interval, so a fault cannot turn
// into a tight loop.
const ALARM_CONTINUE_MS = 5 * 60 * 1000;
// Keys looked at per prefix per sweep. Each prefix has its own allowance and its own
// place to resume, so one prefix with a huge backlog cannot starve the others.
const ALARM_SCAN_PER_PREFIX = 1000;

// Every multi-key delete goes through here: a Durable Object delete takes at most 128
// keys per call, so longer lists are cut up. Duplicates and empty keys are dropped.
// This is the only place in the Worker that calls storage.delete directly.
async function deleteKeys(storage, keys) {
	const list = Array.from(new Set([].concat(keys))).filter((k) => typeof k === 'string' && k !== '');
	for (let i = 0; i < list.length; i += 128) await storage.delete(list.slice(i, i + 128));
	return list.length;
}

// Per-IP guard for bottle writes.
const BOTTLE_IP_RL_MS = 10 * 1000;
const BOTTLE_IP_MAX_PER_TAG = 5;

// Claim-token guessing guard: failed attempts per address and for the node.
const CLAIM_FAIL_WINDOW_MS = 10 * 60 * 1000;
const CLAIM_FAIL_MAX_PER_IP = 6;
const CLAIM_FAIL_MAX_TOTAL = 40;

function isStrongClaimToken(token) {
	const v = String(token || '');
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(v)) return false;
	const counts = {};
	for (const ch of v) counts[ch] = (counts[ch] || 0) + 1;
	const distinct = Object.keys(counts).length;
	const top = Math.max.apply(null, Object.values(counts));
	return distinct >= 10 && top / v.length <= 0.35;
}

// Bottles that travel between tables. The Worker only ever sees ciphertext;
// the group key stays inside the URL fragment and never reaches the server.
const FLOW_TTL_MS = 24 * 3600 * 1000;
const FLOW_DAY_MS = 24 * 3600 * 1000;
const FLOW_MAX_PER_TAG = 30;
const FLOW_PER_DEVICE_DAY = 3;
const FLOW_PER_IP_DAY = 24;
const FLOW_MAX_ROUND = 3;

// Read endpoints are public, so they are rate limited too. A normal client
// polls the flow every 30 s (2 requests/min); these ceilings leave plenty of
// room for a shared venue Wi-Fi while stopping a loop from hammering storage.
const GET_WINDOW_MS = 60 * 1000;
const GET_PER_DEVICE_MIN = 12;
const GET_PER_IP_MIN = 90;

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function json(body, status) {
	return new Response(JSON.stringify(body), { status: status || 200, headers: JSON_HEADERS });
}

const MAX_JSON_BYTES = 64 * 1024;

// Read a JSON body with a hard cap on real UTF-8 bytes. Content-Length can be
// absent or wrong (chunked uploads), so the body is counted as it streams and
// the read is abandoned the moment it goes over.
async function readJson(request, maxBytes = MAX_JSON_BYTES) {
	try {
		const cl = Number(request.headers.get('content-length') || 0);
		if (cl && cl > maxBytes) return null;
		let text = '';
		if (request.body && typeof request.body.getReader === 'function') {
			const reader = request.body.getReader();
			const decoder = new TextDecoder();
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > maxBytes) {
					try { await reader.cancel(); } catch (e) { /* already closed */ }
					return null;
				}
				text += decoder.decode(value, { stream: true });
			}
			text += decoder.decode();
		} else {
			text = await request.text();
			if (new TextEncoder().encode(text).length > maxBytes) return null;
		}
		if (!text) return null;
		return JSON.parse(text);
	} catch (e) {
		return null;
	}
}

// Headers a <meta> CSP cannot carry (frame-ancestors is ignored there).
function withSecurityHeaders(response) {
	if (!response || response.status === 101 || response.webSocket) return response;
	const headers = new Headers(response.headers);
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.set('X-Frame-Options', 'DENY');
	headers.set('Referrer-Policy', 'no-referrer');
	if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', "frame-ancestors 'none'");
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
	async fetch(request, env, ctx) {
		return withSecurityHeaders(await this.route(request, env, ctx));
	},

	async route(request, env, ctx) {
		const url = new URL(request.url);

		const id = env.CHAT_ROOM.idFromName('chat-room');
		const stub = env.CHAT_ROOM.get(id);

		const upgradeHeader = request.headers.get('Upgrade');
		if (upgradeHeader && upgradeHeader === 'websocket') {
			const headers = new Headers(request.headers);
			// Any value the browser sent for this header is overwritten.
			headers.set('x-node-ip', request.headers.get('CF-Connecting-IP') || 'unknown');
			return stub.fetch(new Request(request, { headers }));
		}

		if (url.pathname.startsWith('/api/')) {
			// Every API request, whatever the method, reaches the Durable Object
			// with the address Cloudflare saw. Whatever a browser sent under this
			// header name is overwritten, so it can neither dodge nor frame an IP.
			const headers = new Headers(request.headers);
			headers.set('x-node-ip', request.headers.get('CF-Connecting-IP') || 'unknown');
			return stub.fetch(new Request(request, { headers }));
		}

		const assetRes = await env.ASSETS.fetch(request);
		const secHeaders = new Headers(assetRes.headers);
		secHeaders.set('Content-Security-Policy', contentSecurityPolicy(url));
		secHeaders.set('X-Content-Type-Options', 'nosniff');
		secHeaders.set('Referrer-Policy', 'no-referrer');
		secHeaders.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
		return new Response(assetRes.body, {
			status: assetRes.status,
			statusText: assetRes.statusText,
			headers: secHeaders
		});
	}
};

export class ChatRoom {
	constructor(state, env) {
		this.state = state;
		this.env = env || {};

		// Room whitelist (opt-in). Room names travel only as SHA-256 hashes, so
		// the operator configures plaintext names and we hash them here.
		const rawAllowed = this.env.ALLOWED_ROOMS ? String(this.env.ALLOWED_ROOMS) : '';
		let allowed = null;
		if (rawAllowed.trim()) {
			allowed = new Set();
			rawAllowed.split(',').map(s => s.trim()).filter(Boolean).forEach(name => {
				const h = sha256Hex(name);
				if (h) allowed.add(h);
			});
		}
		this.allowedRoomHashes = allowed;

		this.clients = {};
		this.channels = {};
		this.lastNotifyAt = {};
		// Mailbox writes run one at a time (see withMailboxLock).
		this.mailboxChain = Promise.resolve();
		this.ipCounts = {};

		this.config = {
			seenTimeout: 60000,
			debug: false
		};

		this.keyInitPromise = null;
		this.ensureKeyPair().catch(() => {});
		this.ensureAlarm().catch(() => {});
	}

	async ensureAlarm() {
		const current = await this.state.storage.getAlarm();
		if (!current) await this.state.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
	}

	// One sweep for every bounded collection. Durable Object storage has no
	// per-key expiry, so this alarm is the single source of truth for cleanup.
	//  - Whatever happens, the next alarm is set (a failure must not end the cleanup).
	//  - Each prefix is looked at separately, ALARM_SCAN_PER_PREFIX keys per sweep,
	//    resuming where it stopped: a prefix with a huge backlog cannot starve the others.
	//  - Work left over: the next sweep comes soon. A failure: the normal interval.
	async alarm() {
		let delay = ALARM_INTERVAL_MS;
		try {
			const { more, failed } = await this.sweepStorage(Date.now());
			if (more && !failed) delay = ALARM_CONTINUE_MS;
		} catch (error) {
			logEvent('alarm', error, 'error');
		} finally {
			try { await this.state.storage.setAlarm(Date.now() + delay); } catch (error) { logEvent('alarm-rearm', error, 'error'); }
		}
	}

	// True when `key` (holding `v`) under `prefix` is past its lifetime.
	isStaleKey(prefix, key, v, now) {
		if (prefix === 'report:') return !!v && now - (v.ts || 0) > 30 * 24 * 3600 * 1000;
		if (prefix === 'pause:') return !!v && v.until !== 0 && Number(v.until) < now;
		if (prefix === 'ban:') return !v || Number(v.until || v.ts || 0) < now;
		if (prefix === 'mb:') return !v || now - (v.ts || 0) > MAILBOX_TTL_MS;
		if (prefix === 'meta:') {
			const channel = key.slice(5);
			if (this.channels && this.channels[channel]) return false;
			const touched = Math.max(Number(v && v.emptySince) || 0, Number(v && v.createdAt) || 0);
			if (!v || !v.exists) return now - touched > 24 * 3600 * 1000;
			return !!(v.ttlHours > 0 && v.emptySince
				&& now - v.emptySince > v.ttlHours * 3600 * 1000 + 7 * 24 * 3600 * 1000);
		}
		if (prefix === 'flow:') return !v || !v.c || now - (v.ts || 0) > FLOW_TTL_MS;
		if (prefix === 'claimrl:') return !v || now - (v.ts || 0) > CLAIM_FAIL_WINDOW_MS;
		if (prefix === 'flowrl:' || prefix === 'flowipl:' || prefix === 'flowthread:') return !v || now - (v.ts || 0) > FLOW_DAY_MS;
		return !v || now - (v.ts || Number(v)) > (prefix === 'bottle:' ? BOTTLE_TTL_MS : 60 * 1000);
	}

	// One pass over every prefix. Returns { more, failed }: `more` when some prefix hit
	// its allowance (there may be more to clean), `failed` when any step threw (the
	// other prefixes still ran).
	async sweepStorage(now) {
		const prefixes = ['bottle:', 'ban:', 'pause:', 'reportrl:', 'bottlerl:', 'bottleiprl:', 'claimrl:', 'report:', 'mb:', 'meta:', 'flow:', 'flowrl:', 'flowipl:', 'flowthread:', 'getrl:'];
		let cursors = {};
		try { cursors = (await this.state.storage.get('alarmcursor')) || {}; } catch (error) { cursors = {}; }
		let more = false;
		let failed = false;
		for (const prefix of prefixes) {
			try {
				const options = { prefix, limit: ALARM_SCAN_PER_PREFIX };
				if (typeof cursors[prefix] === 'string' && cursors[prefix].startsWith(prefix)) options.startAfter = cursors[prefix];
				const list = await this.state.storage.list(options);
				const stale = [];
				let last = null;
				for (const [key, v] of list) {
					last = key;
					if (this.isStaleKey(prefix, key, v, now)) stale.push(key);
				}
				if (stale.length) await deleteKeys(this.state.storage, stale);
				if (list.size >= ALARM_SCAN_PER_PREFIX) { cursors[prefix] = last; more = true; } else delete cursors[prefix];
			} catch (error) {
				failed = true;
				logEvent('alarm-prefix', error, 'error');
			}
		}
		try {
			if (Object.keys(cursors).length) await this.state.storage.put('alarmcursor', cursors);
			else await deleteKeys(this.state.storage, 'alarmcursor');
		} catch (error) { failed = true; logEvent('alarm-cursor', error, 'error'); }
		return { more, failed };
	}

	async ensureKeyPair() {
		if (this.keyPair) return;
		if (!this.keyInitPromise) {
			this.keyInitPromise = this.initRSAKeyPair()
				.catch((error) => {
					this.keyInitPromise = null;
					throw error;
				});
		}
		await this.keyInitPromise;
	}

	async initRSAKeyPair() {
		try {
			let stored = await this.state.storage.get('rsaKeyPair');
			if (!stored) {
				console.log('Generating new RSA keypair...');
				const keyPair = await crypto.subtle.generateKey(
					{
						name: 'RSASSA-PKCS1-v1_5',
						modulusLength: 2048,
						publicExponent: new Uint8Array([1, 0, 1]),
						hash: 'SHA-256'
					},
					true,
					['sign', 'verify']
				);

				const [publicKeyBuffer, privateKeyBuffer] = await Promise.all([
					crypto.subtle.exportKey('spki', keyPair.publicKey),
					crypto.subtle.exportKey('pkcs8', keyPair.privateKey)
				]);

				stored = {
					rsaPublic: btoa(String.fromCharCode(...new Uint8Array(publicKeyBuffer))),
					rsaPrivateData: Array.from(new Uint8Array(privateKeyBuffer)),
					createdAt: Date.now()
				};

				await this.state.storage.put('rsaKeyPair', stored);
				console.log('RSA key pair generated and stored');
			}

			if (stored.rsaPrivateData) {
				const privateKeyBuffer = new Uint8Array(stored.rsaPrivateData);
				stored.rsaPrivate = await crypto.subtle.importKey(
					'pkcs8',
					privateKeyBuffer,
					{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
					false,
					['sign']
				);
			}
			this.keyPair = stored;

			// The node identity is stable for the life of this Durable Object.
			// Old builds rotated the RSA key every 24h; browsers pin the first
			// fingerprint they see, so that silently locked out every returning
			// visitor. If a redeploy really creates a new identity, the owner can
			// explicitly re-trust it from the admin panel.
		} catch (error) {
			console.error('Error initializing RSA key pair:', error);
			throw error;
		}
	}

	// ---- HTTP: public endpoints and the admin API ---------------------------

	async fetch(request) {
		const url = new URL(request.url);

		if (url.pathname.startsWith('/api/')) {
			return this.handleApi(request, url);
		}

		const upgradeHeader = request.headers.get('Upgrade');
		if (!upgradeHeader || upgradeHeader !== 'websocket') {
			return new Response('Expected WebSocket Upgrade', { status: 426 });
		}

		await this.ensureKeyPair();
		if (!this.keyPair) {
			return new Response('Server key not ready', { status: 503 });
		}

		// A disabled node refuses new sockets outright.
		const node = await this.loadNode();
		if (node.disabled) {
			return new Response('This node has been disabled by its owner.', { status: 503 });
		}

		const ip = String(request.headers.get('x-node-ip') || 'unknown');
		// Reserve the slot in the same synchronous step as the check. handleSession
		// awaits before it registers the client, and without a reservation a burst
		// of simultaneous upgrades would all pass the check.
		this.pendingIp = this.pendingIp || {};
		this.pendingTotal = this.pendingTotal || 0;
		if (((this.ipCounts[ip] || 0) + (this.pendingIp[ip] || 0)) >= perIpConnLimit(this.env) ||
			Object.keys(this.clients).length + this.pendingTotal >= MAX_CONN_TOTAL) {
			return new Response('Too many connections', { status: 429 });
		}
		this.pendingIp[ip] = (this.pendingIp[ip] || 0) + 1;
		this.pendingTotal += 1;

		const webSocketPair = new WebSocketPair();
		const [client, server] = Object.values(webSocketPair);

		this.handleSession(server, ip, () => this.releaseReservation(ip));

		return new Response(null, { status: 101, webSocket: client });
	}

	async handleApi(request, url) {
		const path = url.pathname;
		const method = request.method.toUpperCase();

		try {
			// Public: branding, so the page can render the owner's name.
			if (path === '/api/brand' && method === 'GET') {
				const brand = await this.loadBrand();
				return json({ ok: true, brand });
			}

			// Public: tag settings + the current day index for a tag.
			const tagMatch = path.match(/^\/api\/tag\/([A-Za-z0-9_-]{6,24})$/);
			if (tagMatch && method === 'GET') {
				const tag = await this.loadTag(tagMatch[1]);
				if (!tag || !tag.enabled) return json({ ok: false, error: 'not_found' }, 404);
				return json({
					ok: true,
					tag: {
						id: tag.id,
						mode: tag.mode,
						rotationHours: tag.rotationHours,
						validDays: tag.validDays,
						tzOffsetMinutes: tag.tzOffsetMinutes,
						rotateHour: tag.rotateHour,
						version: tag.version || 1,
						ownerPub: tag.ownerPub || '',
						openFrom: tag.openFrom === undefined ? null : tag.openFrom,
						openTo: tag.openTo === undefined ? null : tag.openTo,
						hoursOpen: isTagOpen(tag),
						dayIndex: currentDayIndex(tag),
						// Lets a client show "this link expires in N days".
						serverTime: Date.now()
					}
				});
			}

			// Public: encrypted table bottles. The Worker only ever sees
			// ciphertext and opaque device hashes.
			if (path === '/api/bottle' && method === 'GET') {
				return this.handleBottleGet(url, request);
			}
			if (path === '/api/bottle' && method === 'POST') {
				return this.handleBottlePost(request);
			}

			// Public: bottles that travel between tables. Same ciphertext-only
			// model as /api/bottle — the Worker never sees the group key.
			if (path === '/api/flow' && method === 'GET') {
				return this.handleFlowGet(url, request);
			}
			if (path === '/api/flow' && method === 'POST') {
				return this.handleFlowPost(request);
			}

			// Public: report a room. Metadata only — never message content.
			if (path === '/api/report' && method === 'POST') {
				return this.handleReport(request);
			}

			// Public: redeem a CLAIM_TOKEN once, in exchange for a random owner
			// secret. The token itself is never stored and stops working as soon
			// as the node has an owner.
			if (path === '/api/claim' && method === 'POST') {
				const body = await readJson(request);
				const rawIp = request.headers.get('x-node-ip') || request.headers.get('CF-Connecting-IP') || 'unknown';
				const claimIp = (sha256Hex('claim|' + String(rawIp)) || '').slice(0, 12);
				return this.handleClaim(body && body.token, claimIp);
			}

			// Public: does this node still need to be claimed? Used by the setup
			// page and the first-run banner. Deliberately says nothing else.
			if (path === '/api/status' && method === 'GET') {
				const node = await this.loadNode();
				return json({
					ok: true,
					claimed: !!node.ownerHash,
					claimMode: node.ownerHash ? null : this.claimMode(),
					disabled: !!node.disabled,
					allowPlainReports: !!node.allowPlainReports,
					serverKeyFingerprint: await this.keyFingerprint()
				});
			}

			// Everything below needs the owner secret.
			if (path.startsWith('/api/admin/')) {
				const secret = request.headers.get('x-owner-secret') || '';
				const node = await this.loadNode();
				if (!node.ownerHash || !safeEqual(sha256Hex(secret) || '', node.ownerHash)) {
					return json({ ok: false, error: 'forbidden' }, 403);
				}
				return this.handleAdmin(request, url, method, path);
			}

			return json({ ok: false, error: 'not_found' }, 404);
		} catch (error) {
			logEvent('api', error, 'error');
			return json({ ok: false, error: 'server_error' }, 500);
		}
	}

	async handleAdmin(request, url, method, path) {
		// GET /api/admin/state — everything the panel needs in one round trip.
		if (path === '/api/admin/state' && method === 'GET') {
			const [node, brand, tags, reports] = await Promise.all([
				this.loadNode(), this.loadBrand(), this.listTags(), this.listReports()
			]);
			return json({
				ok: true,
				node: { claimed: !!node.ownerHash, disabled: !!node.disabled, allowPlainReports: !!node.allowPlainReports },
				notifyUrl: node.notifyUrl || '',
				notifyLang: node.notifyLang || 'en',
				brand,
				tags,
				reports,
				serverKeyFingerprint: await this.keyFingerprint()
			});
		}

		// Owner-only message alert webhook. Stored on the node so the buyer never
		// has to type into the Cloudflare dashboard. Test sends the same payload
		// as a real alert so they can confirm delivery on their phone.
		if (path === '/api/admin/notify' && method === 'POST') {
			const body = await readJson(request);
			const isTest = !!(body && body.test);
			const node = await this.loadNode();
			const raw = body && Object.prototype.hasOwnProperty.call(body, 'url') ? body.url : node.notifyUrl;
			const url = parseNotifyUrl(raw);
			if (url === null) return json({ ok: false, error: 'bad_url' }, 400);
			const lang = body && NOTIFY_COPY[body.lang] ? body.lang
				: (NOTIFY_COPY[node.notifyLang] ? node.notifyLang : 'en');
			node.notifyUrl = url;
			node.notifyLang = lang;
			await this.state.storage.put('node', node);
			if (!isTest) return json({ ok: true, notifyUrl: url, notifyLang: lang });
			if (!url) return json({ ok: false, error: 'bad_url' }, 400);
			try {
				const sent = await sendNotify(url, NOTIFY_COPY[lang].test[0], NOTIFY_COPY[lang].test[1]);
				if (!sent.ok) return json({ ok: false, error: 'test_failed', status: sent.status }, 502);
				return json({ ok: true, notifyUrl: url, notifyLang: lang, delivered: true });
			} catch (e) {
				logEvent('notify-test', e, 'error');
				return json({ ok: false, error: 'test_failed' }, 502);
			}
		}

		if (path === '/api/admin/brand' && method === 'POST') {
			const body = await readJson(request);
			const brand = sanitizeBrand(body && body.brand, await this.loadBrand());
			await this.state.storage.put('brand', brand);
			return json({ ok: true, brand });
		}

		if (path === '/api/admin/tag' && method === 'POST') {
			const body = await readJson(request);
			if (!body || !isString(body.id) || !LIMITS.tagIdPattern.test(body.id)) {
				return json({ ok: false, error: 'bad_tag_id' }, 400);
			}
			if (await this.loadTag(body.id)) {
				return json({ ok: false, error: 'tag_exists' }, 409);
			}
			const tag = sanitizeTagInput(body, null);
			tag.id = body.id;
			tag.createdAt = Date.now();
			if (!tag.policy) tag.policy = 'doorbell';       // new tags: visitors only reach the owner
			applyTagProof(tag, null, body);
			await this.state.storage.put('tag:' + tag.id, tag);
			await rememberTagRoom(this.state.storage, tag);
			return json({ ok: true, tag: adminTagView(tag) });
		}

		const tagUpdate = path.match(/^\/api\/admin\/tag\/([A-Za-z0-9_-]{6,24})$/);
		if (tagUpdate && method === 'PUT') {
			const existing = await this.loadTag(tagUpdate[1]);
			if (!existing) return json({ ok: false, error: 'not_found' }, 404);
			const body = await readJson(request);
			const tag = sanitizeTagInput(body || {}, existing);
			tag.id = existing.id;
			tag.createdAt = existing.createdAt;
			recordRotationChange(tag, existing, Date.now());
			applyTagProof(tag, existing, body);
			await this.state.storage.put('tag:' + tag.id, tag);
			await rememberTagRoom(this.state.storage, tag);
			// A policy change applies to people already connected, not only to the
			// next ones: moving a tag to doorbell must hide visitors at once.
			if (tagPolicy(tag) !== tagPolicy(existing)) this.applyPolicyToLive(tag);
			// Switching a tag off ends the visitors already inside it too, not only the
			// next ones. The owner stays connected.
			if (existing.enabled && !tag.enabled) this.disconnectTagVisitors(tag.id, null, 4405, 'tag_disabled');
			return json({ ok: true, tag: adminTagView(tag) });
		}
		if (tagUpdate && method === 'DELETE') {
			const id = tagUpdate[1];
			await deleteKeys(this.state.storage, 'tag:' + id);
			const indexed = await this.state.storage.list({ prefix: 'rh:' });
			const stale = [];
			for (const [key, v] of indexed) if (v && v.t === id) stale.push(key);
			if (stale.length) await deleteKeys(this.state.storage, stale);
			return json({ ok: true });
		}
		const tagReset = path.match(/^\/api\/admin\/tag\/([A-Za-z0-9_-]{6,24})\/reset$/);
		if (tagReset && method === 'POST') {
			// Read the request first, then the tag, so the stretch between loading the
			// tag and saving it contains no waiting on the network.
			const body = await readJson(request);
			const existing = await this.loadTag(tagReset[1]);
			if (!existing) return json({ ok: false, error: 'not_found' }, 404);
			const oldVersion = Number(existing.version) || 1;
			// At the version ceiling a reset could not make a new link. Say so instead
			// of replacing the proof for a link that did not change.
			if (oldVersion >= LIMITS.versionMax) return json({ ok: false, error: 'version_limit' }, 409);
			const tag = Object.assign({}, existing, { version: oldVersion + 1 });
			// Note when the old link stopped working: after a note's lifetime its room
			// cannot hold anything, so later history requests skip it.
			tag.retired = (Array.isArray(existing.retired) ? existing.retired : [])
				.filter((r) => r && r.v !== oldVersion)
				.concat([{ v: oldVersion, at: Date.now() }])
				.slice(-MAILBOX_RETIRED_KEEP);
			applyTagProof(tag, existing, body);
			await this.state.storage.put('tag:' + tag.id, tag);
			await rememberTagRoom(this.state.storage, tag);
			// The old link must stop working for people already connected through it,
			// not only for the next ones. The owner stays.
			this.disconnectTagVisitors(tag.id, tag.version, 4412, 'tag_link_reset');
			// Default: the old link stops working, the notes already left stay until they
			// expire. `purge` is the explicit "revoke and clear" choice.
			let purged = false;
			if (body && body.purge === true) {
				try { purged = await this.purgeOldMailboxes(tag); } catch (error) { logEvent('mailbox-purge', error, 'error'); }
			}
			return json({ ok: true, purged, tag: adminTagView(tag) });
		}

		// Bottle moderation: the four levers required by the compliance plan.
		if (path === '/api/admin/bottles' && method === 'GET') {
			const tagFilter = String(url.searchParams.get('tag') || '');
			const list = await this.state.storage.list({ prefix: tagFilter ? 'bottle:' + tagFilter + ':' : 'bottle:' });
			const now = Date.now();
			const items = [];
			const stale = [];
			for (const [key, v] of list) {
				if (!v || !v.c || now - (v.ts || 0) > BOTTLE_TTL_MS) { stale.push(key); continue; }
				items.push({ tag: key.split(':')[1], id: v.id, ts: v.ts });
			}
			if (stale.length) await deleteKeys(this.state.storage, stale);
			items.sort((a, b) => b.ts - a.ts);
			return json({ ok: true, bottles: items.slice(0, 200) });
		}
		if (path === '/api/admin/bottle/delete' && method === 'POST') {
			const body = await readJson(request);
			const tag = String((body && body.tag) || '').slice(0, 24);
			const id = String((body && body.id) || '');
			if (!LIMITS.tagIdPattern.test(tag) || !/^[\w-]+$/.test(id)) return json({ ok: false, error: 'bad_request' }, 400);
			await deleteKeys(this.state.storage, 'bottle:' + tag + ':' + id);
			return json({ ok: true });
		}
		if (path === '/api/admin/bottle/ban' && method === 'POST') {
			const body = await readJson(request);
			const tag = String((body && body.tag) || '').slice(0, 24);
			const dh = String((body && body.dh) || '').slice(0, 64);
			if (!LIMITS.tagIdPattern.test(tag) || !/^[A-Za-z0-9_-]{8,64}$/.test(dh)) return json({ ok: false, error: 'bad_request' }, 400);
			await this.state.storage.put('ban:' + tag + ':' + dh, { ts: Date.now(), until: Date.now() + BAN_TTL_MS });
			return json({ ok: true });
		}
		if (path === '/api/admin/bottle/pause' && method === 'POST') {
			const body = await readJson(request);
			const tag = String((body && body.tag) || '').slice(0, 24);
			if (!LIMITS.tagIdPattern.test(tag)) return json({ ok: false, error: 'bad_request' }, 400);
			const until = (body && body.until) === 0 ? 0 : Date.now() + 24 * 3600 * 1000;
			await this.state.storage.put('pause:' + tag, { until });
			return json({ ok: true, until });
		}

		// Kill switch: disconnect everyone and refuse new connections.
		if (path === '/api/admin/disable' && method === 'POST') {
			const body = await readJson(request);
			const disabled = !!(body && body.disabled);
			const node = await this.loadNode();
			node.disabled = disabled;
			await this.state.storage.put('node', node);
			if (disabled) this.disconnectAll(4430, 'node_disabled');
			return json({ ok: true, disabled });
		}

		// Exact-text attachments on reports are OFF unless the owner turns them on.
		if (path === '/api/admin/reports/plain' && method === 'POST') {
			const body = await readJson(request);
			const node = await this.loadNode();
			node.allowPlainReports = !!(body && body.allow);
			await this.state.storage.put('node', node);
			return json({ ok: true, allowPlainReports: node.allowPlainReports });
		}

		if (path === '/api/admin/reports/clear' && method === 'POST') {
			const list = await this.state.storage.list({ prefix: 'report:' });
			if (list.size) await deleteKeys(this.state.storage, [...list.keys()]);
			return json({ ok: true });
		}

		return json({ ok: false, error: 'not_found' }, 404);
	}

	// Reports store only what is needed to act: which room, when, and a coarse
	// caller address. Never the message text — the server cannot read it anyway,
	// and storing plaintext would break the product's core promise.
	async handleReport(request) {
		const body = await readJson(request);
		if (!body || !isString(body.room)) return json({ ok: false, error: 'bad_request' }, 400);

		const now = Date.now();
		const room = String(body.room).slice(0, 80);
		// Only fixed reason codes are stored by default. A reporter may opt in
		// to attach the exact text; that is the only plaintext path in the whole
		// product and the privacy policy says so explicitly.
		const reasonCode = String(body.reason || 'other');
		const REASONS = { harassment: 'harassment', advertising: 'advertising', illegal: 'illegal', other: 'other' };
		const reason = REASONS[reasonCode] || 'other';
		// Off by default: only when the node owner has switched it on is an
		// exact text accepted at all. Otherwise it is dropped here, even if a
		// hand-made request asks for it.
		const reportNode = await this.loadNode();
		const attached = (reportNode.allowPlainReports === true && body.attachPlain === true)
			? String(body.plain || '').trim().slice(0, REPORT_MAX_CHARS)
			: '';
		// A coarse address, not a full IP: enough to spot a pattern, not enough
		// to build a profile of the reporter.
		const ip = String(request.headers.get('CF-Connecting-IP') || 'unknown');
		const ipHash = (sha256Hex('report|' + ip) || '').slice(0, 12);

		// Rate limit per address so reports cannot be used to flood storage.
		const rlKey = 'reportrl:' + ipHash;
		const last = await this.state.storage.get(rlKey);
		if (last && now - last < 60 * 1000) {
			return json({ ok: false, error: 'rate_limited' }, 429);
		}
		await this.state.storage.put(rlKey, now);

		const id = String(now).padStart(14, '0') + '-' + randomId(4);
		await this.state.storage.put('report:' + id, { id, room, reason, plain: attached, ipHash, ts: now });

		// Keep the list bounded.
		const list = await this.state.storage.list({ prefix: 'report:' });
		if (list.size > REPORT_MAX) {
			const keys = [...list.keys()].sort();
			await deleteKeys(this.state.storage, keys.slice(0, list.size - REPORT_MAX));
		}

		this.notifyReport(room, reason);
		return json({ ok: true });
	}

	async listReports() {
		const list = await this.state.storage.list({ prefix: 'report:' });
		return [...list.entries()]
			.map(([, v]) => v)
			.sort((a, b) => (b.ts || 0) - (a.ts || 0))
			.slice(0, REPORT_MAX);
	}

	// ---- Node ownership ------------------------------------------------------

	// Redeem the deploy-time token for a brand new owner secret. Keeping the
	// token as the owner secret made it a permanent bearer credential; here it
	// is only ever compared with a hash and then discarded. With no token set on
	// a node that was never reset, claimMode() is 'auto': the first person to
	// open it and click "this is my node" becomes its owner (one-shot).
	// A spent token stays spent even if RESET_OWNER clears the node: to take a
	// node back the operator must set BOTH a new CLAIM_TOKEN and RESET_OWNER, so
	// a reset can never turn the node into "first visitor wins".
	claimMode() {
		const tok = String((this.env && this.env.CLAIM_TOKEN) || '').trim();
		if (tok) return isStrongClaimToken(tok) ? 'token' : 'weak';
		if (String((this.env && this.env.ALLOW_UNCLAIMED) || '') === '1') return 'open';
		if (String((this.env && this.env.RESET_OWNER) || '').trim()) return 'none';
		return 'auto';
	}

	async claimThrottled(ip) {
		const now = Date.now();
		const ipRec = await this.state.storage.get('claimrl:' + ip);
		if (ipRec && now - (ipRec.ts || 0) < CLAIM_FAIL_WINDOW_MS && (ipRec.n || 0) >= CLAIM_FAIL_MAX_PER_IP) return true;
		const totRec = await this.state.storage.get('claimrl:total');
		if (totRec && now - (totRec.ts || 0) < CLAIM_FAIL_WINDOW_MS && (totRec.n || 0) >= CLAIM_FAIL_MAX_TOTAL) return true;
		return false;
	}

	async claimFailed(ip) {
		const now = Date.now();
		for (const [k, max] of [['claimrl:' + ip, CLAIM_FAIL_MAX_PER_IP], ['claimrl:total', CLAIM_FAIL_MAX_TOTAL]]) {
			const cur = await this.state.storage.get(k);
			const fresh = !cur || now - (cur.ts || 0) >= CLAIM_FAIL_WINDOW_MS;
			const nextN = Math.min(max + 1, (fresh ? 0 : (cur.n || 0)) + 1);
			await this.state.storage.put(k, { n: nextN, ts: fresh ? now : cur.ts });
		}
	}

	// Zero-typing claim: no token is configured and the node was never reset, so
	// the first person to confirm becomes its owner. One-shot and serialized
	// under nodeLock: after the first success every later call sees ownerHash
	// and is refused. Only this endpoint claims in 'auto' mode; a WebSocket join
	// never does.
	async handleAutoClaim(ip) {
		if (this.claimMode() !== 'auto') return json({ ok: false, error: 'claim_token_required' }, 403);
		if (await this.claimThrottled(ip)) return json({ ok: false, error: 'too_many_attempts' }, 429);
		this.nodeLock = (this.nodeLock || Promise.resolve()).catch(() => null).then(async () => {
			const node = await this.loadNode();
			if (node.ownerHash) return json({ ok: false, error: 'already_claimed' }, 409);
			const ownerSecret = randomId(24);
			node.ownerHash = sha256Hex(ownerSecret);
			node.claimMode = 'auto';
			await this.state.storage.put('node', node);
			return json({ ok: true, ownerSecret });
		});
		return this.nodeLock;
	}

	async handleClaim(token, ip) {
		const claimToken = String((this.env && this.env.CLAIM_TOKEN) || '').trim();
		if (!claimToken) {
			return this.claimMode() === 'auto'
				? this.handleAutoClaim(ip)
				: json({ ok: false, error: 'claim_token_required' }, 403);
		}
		if (!isStrongClaimToken(claimToken)) return json({ ok: false, error: 'claim_token_weak' }, 403);
		const supplied = String(token || '').trim();
		const tokenOk = !!supplied && safeEqual(sha256Hex(claimToken) || '', sha256Hex(supplied) || '');
		if (!tokenOk) {
			// The throttle only ever slows down WRONG guesses. The token is long and
			// random, so guessing is hopeless anyway; what the counters must not do is
			// let a stranger's failed attempts lock the real owner out of a new node.
			if (await this.claimThrottled(ip)) return json({ ok: false, error: 'too_many_attempts' }, 429);
			await this.claimFailed(ip);
			return json({ ok: false, error: 'bad_claim_token' }, 403);
		}

		this.nodeLock = (this.nodeLock || Promise.resolve()).catch(() => null).then(async () => {
			const usedKey = sha256Hex('claim|' + claimToken);
			const used = (await this.state.storage.get('usedClaims')) || [];
			if (used.includes(usedKey)) return json({ ok: false, error: 'claim_token_used' }, 403);

			const node = await this.loadNode();
			if (node.ownerHash) return json({ ok: false, error: 'already_claimed' }, 409);

			const ownerSecret = randomId(24);
			node.ownerHash = sha256Hex(ownerSecret);
			node.claimMode = 'exchanged';
			await this.state.storage.put('node', node);
			used.push(usedKey);
			await this.state.storage.put('usedClaims', used.slice(-20));
			return json({ ok: true, ownerSecret });
		});
		return this.nodeLock;
	}

	async loadNode() {
		const reset = String((this.env && this.env.RESET_OWNER) || '');
		let node = await this.state.storage.get('node');
		if (!node || node.resetToken !== reset) {
			node = { ownerHash: null, resetToken: reset, disabled: false, createdAt: Date.now() };
			await this.state.storage.put('node', node);
		}
		if (node.disabled === undefined) node.disabled = false;
		return node;
	}

	// Claiming a fresh node over the WebSocket needs either:
	//   - CLAIM_TOKEN (deploy.cmd generates one), or
	//   - ALLOW_UNCLAIMED=1, an explicit operator opt-out kept for nodes
	//     upgraded from old builds.
	// A node with neither is claimed only through POST /api/claim after one
	// click ('auto' mode, see handleAutoClaim); joining a room never claims it,
	// so a script that only speaks the chat protocol cannot take a fresh node.
	async resolveOwner(secretHash) {
		this.nodeLock = (this.nodeLock || Promise.resolve()).catch(() => null).then(async () => {
			const node = await this.loadNode();
			if (!secretHash) return { isOwner: false, claimed: false, reason: 'no_secret' };
			if (node.ownerHash) {
				return { isOwner: safeEqual(node.ownerHash, secretHash), claimed: false, reason: 'known' };
			}

			const claimToken = String((this.env && this.env.CLAIM_TOKEN) || '').trim();
			let issuedOwnerSecret = null;
			let usedKey = null;
			if (claimToken && !isStrongClaimToken(claimToken)) {
				return { isOwner: false, claimed: false, reason: 'claim_token_weak' };
			}
			if (claimToken) {
				// The token is only redeemed, never stored. The real owner proof
				// is a fresh random secret generated here and handed back once
				// over the already-encrypted channel. Reusing the token as the
				// owner secret made it a permanent bearer credential.
				if (!safeEqual(sha256Hex(claimToken) || '', secretHash)) {
					return { isOwner: false, claimed: false, reason: 'bad_claim_token' };
				}
				usedKey = sha256Hex('claim|' + claimToken);
				const used = (await this.state.storage.get('usedClaims')) || [];
				if (used.includes(usedKey)) {
					return { isOwner: false, claimed: false, reason: 'claim_token_used' };
				}
				issuedOwnerSecret = randomId(24);
				node.ownerHash = sha256Hex(issuedOwnerSecret);
				node.claimMode = 'exchanged';
			} else if (this.claimMode() === 'open') {
				// Legacy opt-in (ALLOW_UNCLAIMED=1): the first visitor to join
				// becomes the owner, as in old builds.
				node.ownerHash = secretHash;
				node.claimMode = 'legacy';
			} else {
				return { isOwner: false, claimed: false, reason: 'claim_token_required' };
			}

			await this.state.storage.put('node', node);
			if (usedKey) {
				const used = (await this.state.storage.get('usedClaims')) || [];
				used.push(usedKey);
				await this.state.storage.put('usedClaims', used.slice(-20));
			}
			return { isOwner: true, claimed: true, reason: 'claimed', issuedOwnerSecret };
		});
		return this.nodeLock;
	}

	async loadBrand() {
		const stored = await this.state.storage.get('brand');
		return Object.assign({}, DEFAULT_BRAND, stored || {});
	}

	async keyFingerprint() {
		try {
			if (!this.keyPair || !this.keyPair.rsaPublic) return null;
			const bytes = Uint8Array.from(atob(this.keyPair.rsaPublic), c => c.charCodeAt(0));
			const digest = await crypto.subtle.digest('SHA-256', bytes);
			return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
		} catch (error) {
			logEvent('keyFingerprint', error, 'error');
			return null;
		}
	}

	// ---- Tag registry --------------------------------------------------------

	async loadTag(tagId) {
		if (!isString(tagId) || !LIMITS.tagIdPattern.test(tagId)) return null;
		return (await this.state.storage.get('tag:' + tagId)) || null;
	}

	async listTags() {
		const list = await this.state.storage.list({ prefix: 'tag:' });
		return [...list.entries()]
			.map(([, v]) => adminTagView(v))
			.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
	}

	// ---- WebSocket session ---------------------------------------------------

	releaseReservation(ip) {
		if (this.pendingIp && this.pendingIp[ip]) {
			this.pendingIp[ip] -= 1;
			if (!this.pendingIp[ip]) delete this.pendingIp[ip];
		}
		if (this.pendingTotal) this.pendingTotal -= 1;
	}

	async handleSession(connection, ip = 'unknown', release = () => {}) {
		connection.accept();

		try {
			await this.cleanupOldConnections();
		} catch (e) {
			release();
			this.closeConnection(connection);
			return;
		}

		const clientId = generateClientId();
		if (!clientId || this.clients[clientId]) {
			release();
			this.closeConnection(connection);
			return;
		}

		logEvent('connection', clientId, 'debug');
		this.clients[clientId] = {
			connection: connection,
			seen: getTime(),
			ip: ip,
			limiter: createLimiter(getTime()),
			isOwner: false,
			deviceId: '',
			key: null,
			shared: null,
			channel: null,
			tagId: null
		};
		this.ipCounts[ip] = (this.ipCounts[ip] || 0) + 1;
		release();   // the real count has replaced the reservation

		try {
			logEvent('sending-public-key', clientId, 'debug');
			this.sendMessage(connection, JSON.stringify({
				type: 'server-key',
				key: this.keyPair.rsaPublic
			}));
		} catch (error) {
			logEvent('sending-public-key', error, 'error');
		}

		connection.addEventListener('message', async (event) => {
			const message = event.data;

			if (!isString(message) || !this.clients[clientId]) {
				return;
			}

			const nowMs = getTime();
			this.clients[clientId].seen = nowMs;

			// Flood guard (see limiter.js): drop first, disconnect only on sustained abuse.
			const verdict = admit(this.clients[clientId].limiter, utf8Length(message), nowMs);
			if (verdict !== 'ok') {
				if (verdict === 'close') {
					logEvent('flood-close', clientId, 'info');
					this.closeConnection(connection, 1008, 'rate_limited');
				}
				return;
			}

			if (message === 'ping') {
				this.sendMessage(connection, 'pong');
				return;
			}

			logEvent('message', [clientId, typeof message === 'string' ? message.length : 0], 'debug');

			if (!this.clients[clientId].shared && message.length < 2048) {
				try {
					const keys = await crypto.subtle.generateKey(
						{ name: 'ECDH', namedCurve: 'P-384' },
						true,
						['deriveBits', 'deriveKey']
					);

					const publicKeyBuffer = await crypto.subtle.exportKey('raw', keys.publicKey);

					const signature = await crypto.subtle.sign(
						{ name: 'RSASSA-PKCS1-v1_5' },
						this.keyPair.rsaPrivate,
						publicKeyBuffer
					);

					const clientPublicKeyHex = message;
					if (!/^[0-9a-f]+$/.test(clientPublicKeyHex) || clientPublicKeyHex.length % 2 !== 0) {
						this.closeConnection(connection);
						return;
					}
					const clientPublicKeyBytes = new Uint8Array(clientPublicKeyHex.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));

					const clientPublicKey = await crypto.subtle.importKey(
						'raw',
						clientPublicKeyBytes,
						{ name: 'ECDH', namedCurve: 'P-384' },
						false,
						[]
					);

					const sharedSecretBits = await crypto.subtle.deriveBits(
						{ name: 'ECDH', public: clientPublicKey },
						keys.privateKey,
						384
					);
					this.clients[clientId].shared = new Uint8Array(sharedSecretBits).slice(8, 40);

					const response = Array.from(new Uint8Array(publicKeyBuffer))
						.map(b => b.toString(16).padStart(2, '0')).join('') +
						'|' + btoa(String.fromCharCode(...new Uint8Array(signature)));

					this.sendMessage(connection, response);
				} catch (error) {
					logEvent('message-key', [clientId, error], 'error');
					this.closeConnection(connection);
				}
				return;
			}

			if (this.clients[clientId].shared && message.length <= (8 * 1024 * 1024)) {
				this.processEncryptedMessage(clientId, message);
			}
		});

		connection.addEventListener('close', (event) => {
			logEvent('close', [clientId, event && event.code], 'debug');
			const entry = this.clients[clientId];
			if (!entry) return;
			const channel = entry.channel;
			this.dropClient(clientId);
			this.afterLeave(channel, clientId);
		});
	}

	dropClient(clientId) {
		const entry = this.clients[clientId];
		if (!entry) return null;
		delete this.clients[clientId];
		if (entry.ip) {
			this.ipCounts[entry.ip] = Math.max(0, (this.ipCounts[entry.ip] || 1) - 1);
			if (!this.ipCounts[entry.ip]) delete this.ipCounts[entry.ip];
		}
		return entry;
	}

	afterLeave(channel, clientId) {
		if (!channel || !this.channels[channel]) return;
		const members = this.channels[channel];
		const idx = members.indexOf(clientId);
		if (idx >= 0) members.splice(idx, 1);

		if (members.length === 0) {
			delete this.channels[channel];
			this.touchEmpty(channel);
			return;
		}

		try {
			this.broadcastMemberList(channel);
		} catch (error) {
			logEvent('close-list', [clientId, error], 'error');
		}
	}

	processEncryptedMessage(clientId, message) {
		let decrypted = null;

		try {
			decrypted = decryptMessage(message, this.clients[clientId].shared);

			// A failed tag check must not fall through to the action handlers.
			if (!decrypted || !isObject(decrypted) || !isString(decrypted.a)) {
				logEvent('message-unauthenticated', clientId, 'info');
				return;
			}

			logEvent('message-decrypted', [clientId, decrypted.a], 'debug');

			const action = decrypted.a;

			if (action === 'j') {
				this.handleJoinChannel(clientId, decrypted).catch((e) => logEvent('join', e, 'error'));
			} else if (action === 'c') {
				this.handleClientMessage(clientId, decrypted);
			} else if (action === 'w') {
				this.handleChannelMessage(clientId, decrypted);
			} else if (action === 'o') {
				this.handleOwnerOp(clientId, decrypted).catch((e) => logEvent('owner-op', e, 'error'));
			} else if (action === 'p') {
				this.handleMailboxPut(clientId, decrypted).catch((e) => logEvent('mailbox-put', e, 'error'));
			} else if (action === 'k') {
				this.handleMailboxDelete(clientId, decrypted).catch((e) => logEvent('mailbox-delete', e, 'error'));
			} else if (action === 'h') {
				this.handleMailboxHistory(clientId, decrypted).catch((e) => logEvent('mailbox-history', e, 'error'));
			}
		} catch (error) {
			logEvent('process-encrypted-message', [clientId, error], 'error');
		} finally {
			decrypted = null;
		}
	}

	// Join a room.
	//
	// Two ways in:
	//   1. A registered tag: the client sends the public tag id and the day index
	//      it derived. The server checks the registry, the day window, and that
	//      the room hash really is that tag's room — so a stranger who only knows
	//      the domain cannot open anything.
	//   2. A classic room name, which only the node owner may create. Visitors
	//      may join a room that already exists.
	async handleJoinChannel(clientId, decrypted) {
		const client = this.clients[clientId];
		if (!client || !isString(decrypted.p) || client.channel || client.joining) {
			return;
		}
		client.joining = true;
		const clearJoining = () => { client.joining = false; };

		const roomHash = decrypted.p;
		const rid = isString(decrypted.r) ? decrypted.r : '';
		const channel = rid ? roomHash + '.' + rid : roomHash;

		if (!/^[0-9a-f]{64}$/.test(roomHash) || (rid && !/^[0-9a-f]{64}$/.test(rid))) {
			clearJoining();
			this.denyJoin(clientId, 4400, 'bad_room');
			return;
		}

		const tagId = isString(decrypted.t) ? decrypted.t : '';
		const claimedDayIndex = (decrypted.i === undefined || decrypted.i === null) ? null : Number(decrypted.i);
		// Older stickers carry no &v= and are treated as version 1.
		const claimedVersion = (decrypted.v === undefined || decrypted.v === null) ? 1 : Number(decrypted.v);
		let tag = null;

		if (tagId) {
			tag = await this.loadTag(tagId);
			if (!this.clients[clientId]) return;
			if (!tag) {
				clearJoining();
				logEvent('join-tag-unknown', String(tagId).slice(0, 8), 'info');
				this.denyJoin(clientId, 4404, 'tag_unknown');
				return;
			}
			if (!tag.enabled) {
				clearJoining();
				this.denyJoin(clientId, 4405, 'tag_disabled');
				return;
			}
			// A "Reset link" bumps the version. A sticker printed before the
			// reset carries an older &v= and must no longer be accepted, even
			// if a modified client ignores its own version check.
			if (!Number.isInteger(claimedVersion) || claimedVersion < 1 || claimedVersion > 9999 ||
				claimedVersion !== (Number(tag.version) || 1)) {
				clearJoining();
				logEvent('join-tag-version', String(tagId).slice(0, 8), 'info');
				this.denyJoin(clientId, 4412, 'tag_link_reset');
				return;
			}
			// Key possession. A tag that has a registered proof only admits someone
			// who derived the same proof from the tag key. Tags written before this
			// existed have no proof and keep the old behaviour, so nothing already
			// printed or sold stops working.
			if (tag.proofHash) {
				const proof = isString(decrypted.x) && TAG_PROOF_PATTERN.test(decrypted.x) ? decrypted.x : '';
				if (!proof || !safeEqual(sha256Hex(proof), tag.proofHash)) {
					clearJoining();
					logEvent('join-tag-proof', String(tagId).slice(0, 8), 'info');
					this.denyJoin(clientId, 4403, 'tag_proof');
					return;
				}
			}
			// The room hash must be the one this tag maps to, otherwise anyone
			// could claim a tag id and open an arbitrary room under it.
			const expectedName = tagRoomName(tag.id, tag.mode === 'fixed' ? null : claimedDayIndex, tag.version);
			if (sha256Hex(expectedName) !== roomHash) {
				clearJoining();
				logEvent('join-tag-mismatch', String(tagId).slice(0, 8), 'info');
				this.denyJoin(clientId, 4404, 'tag_room_mismatch');
				return;
			}
			if (!isDayIndexValid(tag, claimedDayIndex)) {
				clearJoining();
				this.denyJoin(clientId, 4406, 'tag_expired');
				return;
			}
			if (!isTagOpen(tag, Date.now())) {
				clearJoining();
				this.denyJoin(clientId, 4407, 'tag_closed_hours');
				return;
			}
		} else {
			// Even without `t`, the room hash may belong to a protected (or
			// disabled) tag. Refuse rather than letting a caller skip the proof
			// or reuse a revoked sticker by dropping t.
			const hidden = await findProtectedTagByRoomHash(this.state.storage, roomHash);
			if (!this.clients[clientId]) return;
			if (hidden) {
				clearJoining();
				logEvent('join-tag-room-hash', String(hidden.tag.id).slice(0, 8), 'info');
				this.denyJoin(clientId, hidden.disabled ? 4405 : 4403,
					hidden.disabled ? 'tag_disabled' : 'tag_proof');
				return;
			}
		}

		if (this.allowedRoomHashes && !this.allowedRoomHashes.has(roomHash)) {
			logEvent('message-join-denied', String(roomHash).slice(0, 8), 'info');
			clearJoining();
			this.denyJoin(clientId, 4403, 'room_not_allowed');
			return;
		}

		try {
			const meta = await this.loadMeta(channel);
			if (!this.clients[clientId]) return;

			const secret = isString(decrypted.s) && decrypted.s.length >= 16 && decrypted.s.length <= 64 ? decrypted.s : null;
			const secretHash = secret ? sha256Hex(secret) : null;

			const { isOwner, claimed, issuedOwnerSecret } = await this.resolveOwner(secretHash);
			if (!this.clients[clientId]) return;
			if (issuedOwnerSecret && this.clients[clientId].shared) {
				// Delivered once, encrypted with the per-connection channel key.
				const ownerWire = encryptMessage({ a: 'owner', p: issuedOwnerSecret }, this.clients[clientId].shared);
				if (ownerWire) this.sendMessage(this.clients[clientId].connection, ownerWire);
			}

			// A registered tag is a legitimate way in even for a visitor: the tag
			// itself is the credential. Everything else needs the room to exist.
			const viaTag = !!tag;

			if (!isOwner && !viaTag) {
				if (!meta.exists) {
					clearJoining();
					this.denyJoin(clientId, 4404, 'room_unknown');
					return;
				}
				if (meta.closed) {
					clearJoining();
					this.denyJoin(clientId, 4410, 'room_closed');
					return;
				}
				if (meta.ttlHours > 0 && meta.emptySince && Date.now() - meta.emptySince > meta.ttlHours * 3600 * 1000) {
					this.clearMailbox(channel);
					clearJoining();
					this.denyJoin(clientId, 4411, 'room_expired');
					return;
				}
			} else if (isOwner) {
				meta.exists = true;
				meta.closed = false;
			} else {
				// Visitor arriving through a tag: the room is created implicitly by
				// the tag, so mark it as existing for later visitors.
				meta.exists = true;
			}

			if (!this.channels[channel] && Object.keys(this.channels).length >= MAX_CHANNELS) {
				clearJoining();
				this.denyJoin(clientId, 4429, 'too_many_rooms');
				return;
			}

			const live = this.channels[channel] || [];
			if (tag && tag.maxMembers > 0 && live.length >= tag.maxMembers) {
				clearJoining();
				this.denyJoin(clientId, 4429, 'tag_full');
				return;
			}

			meta.emptySince = null;
			await this.saveMeta(channel, meta);
			if (tag) await this.state.storage.put('rh:' + roomHash, { t: tag.id });
			if (!this.clients[clientId]) return;

			const wasEmpty = live.length === 0;

			client.channel = channel;
			client.isOwner = isOwner;
			client.justClaimed = claimed;
			client.tagId = tag ? tag.id : null;
			client.tagVersion = tag ? (Number(tag.version) || 1) : 0;
			client.policy = tag ? tagPolicy(tag) : 'shared';
			client.deviceId = isString(decrypted.d) ? decrypted.d.slice(0, 32) : '';

			if (wasEmpty) {
				this.channels[channel] = [clientId];
			} else {
				this.channels[channel].push(clientId);
			}

			clearJoining();
			this.broadcastMemberList(channel);
			this.notifyRoomEntry(channel, client.tagId).catch(() => null);
			await this.deliverMailbox(clientId);
		} catch (error) {
			clearJoining();
			logEvent('message-join', [clientId, error], 'error');
		}
	}

	denyJoin(clientId, code, reason) {
		const client = this.clients[clientId];
		if (!client) return;
		this.closeConnection(client.connection, code, reason);
		this.dropClient(clientId);
	}

	// ---- Encrypted table bottles ---------------------------------------------

	async loadBottleTag(tagId) {
		const tag = await this.loadTag(tagId);
		if (!tag || !tag.enabled) return null;
		return tag;
	}

	// Fixed one-minute window counter. Returns true when the caller is over the
	// limit. Keys carry only hashes; the alarm sweep drops them after a minute.
	async overGetLimit(kind, rawKey, max) {
		const raw = String(rawKey || '');
		if (!raw || raw === 'unknown') return false;
		const now = Date.now();
		const key = 'getrl:' + kind + ':' + (sha256Hex('getrl|' + kind + '|' + raw) || '').slice(0, 16);
		const rl = (await this.state.storage.get(key)) || { n: 0, ts: now };
		if (now - (rl.ts || 0) > GET_WINDOW_MS) { rl.n = 0; rl.ts = now; }
		rl.n += 1;
		await this.state.storage.put(key, rl);
		return rl.n > max;
	}

	async handleBottleGet(url, request) {
		const tagId = String(url.searchParams.get('tag') || '').slice(0, 24);
		if (!LIMITS.tagIdPattern.test(tagId)) return json({ ok: false, error: 'bad_tag' }, 400);
		if (request) {
			const ip = String(request.headers.get('x-node-ip') || '').slice(0, 64);
			const dhRaw = String(url.searchParams.get('dh') || '').slice(0, 64);
			if (await this.overGetLimit('bottle-ip', ip, GET_PER_IP_MIN)
				|| await this.overGetLimit('bottle-dh', dhRaw, GET_PER_DEVICE_MIN)) {
				return json({ ok: false, error: 'rate_limited' }, 429);
			}
		}
		if (!await this.loadBottleTag(tagId)) return json({ ok: false, error: 'not_found' }, 404);
		const dh = String(url.searchParams.get('dh') || '').slice(0, 64);
		const list = await this.state.storage.list({ prefix: 'bottle:' + tagId + ':' });
		const now = Date.now();
		const items = [];
		const stale = [];
		for (const [key, v] of list) {
			if (!v || !v.c || now - (v.ts || 0) > BOTTLE_TTL_MS) { stale.push(key); continue; }
			if (dh && v.dh === dh) continue;
			items.push({ id: v.id, c: v.c, ts: v.ts });
		}
		if (stale.length) await deleteKeys(this.state.storage, stale);
		items.sort((a, b) => b.ts - a.ts);
		return json({ ok: true, bottles: items.slice(0, BOTTLE_MAX_PER_TAG) });
	}

	async handleBottlePost(request) {
		const body = await readJson(request);
		const tagId = String((body && body.tag) || '').slice(0, 24);
		const cipher = String((body && body.c) || '');
		const dh = String((body && body.dh) || '').slice(0, 64);
		if (!LIMITS.tagIdPattern.test(tagId)) return json({ ok: false, error: 'bad_tag' }, 400);
		if (!cipher || cipher.length > BOTTLE_MAX_CIPHER_CHARS) return json({ ok: false, error: 'too_long' }, 400);
		if (!/^[A-Za-z0-9_-]{8,64}$/.test(dh)) return json({ ok: false, error: 'bad_device' }, 400);

		const tag = await this.loadBottleTag(tagId);
		if (!tag) return json({ ok: false, error: 'not_found' }, 404);
		const pause = await this.state.storage.get('pause:' + tagId);
		if (pause && (pause.until === 0 || Number(pause.until) > Date.now())) {
			return json({ ok: false, error: 'paused' }, 403);
		}
		if (await this.state.storage.get('ban:' + tagId + ':' + dh)) {
			return json({ ok: false, error: 'banned' }, 403);
		}

		const now = Date.now();
		const rawIp = request.headers.get('x-node-ip') || request.headers.get('CF-Connecting-IP') || 'unknown';
		const ipHash = (sha256Hex('bottle|' + String(rawIp)) || '').slice(0, 12);
		const ipKey = 'bottleiprl:' + ipHash + ':' + tagId;
		const lastIp = await this.state.storage.get(ipKey);
		if (lastIp && now - (lastIp.ts || 0) < BOTTLE_IP_RL_MS) return json({ ok: false, error: 'rate_limited' }, 429);
		await this.state.storage.put(ipKey, { ts: now });

		const rlKey = 'bottlerl:' + dh + ':' + tagId;
		const last = await this.state.storage.get(rlKey);
		if (last && now - last < BOTTLE_RL_MS) return json({ ok: false, error: 'rate_limited' }, 429);
		// Durable Object storage has no KV-style expirationTtl; the 6-hour
		// alarm below is the single cleanup path for every prefixed key.
		await this.state.storage.put(rlKey, now);

		const list = await this.state.storage.list({ prefix: 'bottle:' + tagId + ':' });
		const stale = [];
		let count = 0;
		let fromThisIp = 0;
		for (const [key, v] of list) {
			if (!v || now - (v.ts || 0) > BOTTLE_TTL_MS) stale.push(key);
			else { count++; if (v.ih === ipHash) fromThisIp++; }
		}
		if (stale.length) await deleteKeys(this.state.storage, stale);
		if (fromThisIp >= BOTTLE_IP_MAX_PER_TAG) return json({ ok: false, error: 'rate_limited' }, 429);
		if (count >= BOTTLE_MAX_PER_TAG) return json({ ok: false, error: 'full' }, 403);

		const id = String(now).padStart(14, '0') + '-' + randomId(4);
		await this.state.storage.put('bottle:' + tagId + ':' + id, { id, c: cipher, ts: now, dh, ih: ipHash });
		return json({ ok: true, id });
	}

	// ---- Bottles that travel between tables --------------------------------

	async checkTagAccess(tagId, dh) {
		const tag = await this.loadBottleTag(tagId);
		if (!tag) return { ok: false, status: 404, error: 'not_found' };
		const pause = await this.state.storage.get('pause:' + tagId);
		if (pause && (pause.until === 0 || Number(pause.until) > Date.now())) {
			return { ok: false, status: 403, error: 'paused' };
		}
		if (!isTagOpen(tag, Date.now())) {
			return { ok: false, status: 403, error: 'closed_hours' };
		}
		if (dh && await this.state.storage.get('ban:' + tagId + ':' + dh)) {
			return { ok: false, status: 403, error: 'banned' };
		}
		return { ok: true, tag };
	}

	async pickFlowTarget(fromTagId) {
		const list = await this.state.storage.list({ prefix: 'tag:' });
		const pool = [];
		for (const [key, tag] of list) {
			const id = key.slice(4);
			if (!tag || tag.enabled === false || id === fromTagId) continue;
			if (!LIMITS.tagIdPattern.test(id)) continue;
			if (!isTagOpen(tag, Date.now())) continue;
			const pause = await this.state.storage.get('pause:' + id);
			if (pause && (pause.until === 0 || Number(pause.until) > Date.now())) continue;
			pool.push(id);
		}
		if (!pool.length) return null;
		return pool[Math.floor(Math.random() * pool.length)];
	}

	async handleFlowGet(url, request) {
		const tagId = String(url.searchParams.get('tag') || '').slice(0, 24);
		const dh = String(url.searchParams.get('dh') || '').slice(0, 64);
		if (!LIMITS.tagIdPattern.test(tagId)) return json({ ok: false, error: 'bad_tag' }, 400);
		if (!/^[A-Za-z0-9_-]{8,64}$/.test(dh)) return json({ ok: false, error: 'bad_device' }, 400);
		if (request) {
			const ip = String(request.headers.get('x-node-ip') || '').slice(0, 64);
			if (await this.overGetLimit('flow-ip', ip, GET_PER_IP_MIN)
				|| await this.overGetLimit('flow-dh', dh, GET_PER_DEVICE_MIN)) {
				return json({ ok: false, error: 'rate_limited' }, 429);
			}
		}
		const access = await this.checkTagAccess(tagId, dh);
		if (!access.ok) return json({ ok: false, error: access.error }, access.status);
		const now = Date.now();
		const list = await this.state.storage.list({ prefix: 'flow:' + tagId + ':' });
		const items = [];
		const stale = [];
		for (const [key, v] of list) {
			if (!v || !v.c || now - (v.ts || 0) > FLOW_TTL_MS) { stale.push(key); continue; }
			if (v.dh === dh) continue; // a table never sees its own bottle come back
			// `from` only tells a reply where to land; the client never renders it.
			items.push({ id: v.id, tid: v.tid || v.id, c: v.c, r: Number(v.r) || 1, from: v.from || '' });
		}
		if (stale.length) await deleteKeys(this.state.storage, stale);
		items.sort((a, b) => String(b.id).localeCompare(String(a.id)));
		return json({ ok: true, bottles: items.slice(0, FLOW_MAX_PER_TAG) });
	}

	async handleFlowPost(request) {
		const body = await readJson(request);
		const from = String((body && body.from) || '').slice(0, 24);
		const to = String((body && body.to) || '').slice(0, 24);
		const cipher = String((body && body.c) || '');
		const dh = String((body && body.dh) || '').slice(0, 64);
		const rawRound = body && body.r !== undefined ? Number(body.r) : 1;
		if (!Number.isInteger(rawRound) || rawRound < 1 || rawRound > FLOW_MAX_ROUND) {
			return json({ ok: false, error: 'bad_round' }, 400);
		}
		const round = rawRound;
		if (!LIMITS.tagIdPattern.test(from)) return json({ ok: false, error: 'bad_tag' }, 400);
		if (!cipher || cipher.length > BOTTLE_MAX_CIPHER_CHARS) return json({ ok: false, error: 'too_long' }, 400);
		if (!/^[A-Za-z0-9_-]{8,64}$/.test(dh)) return json({ ok: false, error: 'bad_device' }, 400);
		const fromAccess = await this.checkTagAccess(from, dh);
		if (!fromAccess.ok) return json({ ok: false, error: fromAccess.error }, fromAccess.status);
		if (round > 1 && (!to || !LIMITS.tagIdPattern.test(to))) {
			return json({ ok: false, error: 'no_target' }, 400);
		}

		const now = Date.now();
		const rlKey = 'flowrl:' + dh;
		const rl = (await this.state.storage.get(rlKey)) || { n: 0, ts: now };
		if (now - (rl.ts || 0) > FLOW_DAY_MS) { rl.n = 0; rl.ts = now; }
		if (rl.n >= FLOW_PER_DEVICE_DAY) return json({ ok: false, error: 'rate_limited' }, 429);

		const rawIp = String(request.headers.get('x-node-ip') || '').slice(0, 64);
		let ipRl = null;
		let ipKey = '';
		if (rawIp && rawIp !== 'unknown') {
			const ipHash = (sha256Hex('flowip|' + rawIp) || '').slice(0, 16);
			ipKey = 'flowipl:' + ipHash;
			ipRl = (await this.state.storage.get(ipKey)) || { n: 0, ts: now };
			if (now - (ipRl.ts || 0) > FLOW_DAY_MS) { ipRl.n = 0; ipRl.ts = now; }
			if (ipRl.n >= FLOW_PER_IP_DAY) return json({ ok: false, error: 'rate_limited' }, 429);
		}

		let target = to;
		if (!target) target = await this.pickFlowTarget(from);
		if (!target || !LIMITS.tagIdPattern.test(target) || target === from) {
			return json({ ok: false, error: 'no_target' }, 404);
		}
		const toAccess = await this.checkTagAccess(target, null);
		if (!toAccess.ok) return json({ ok: false, error: 'no_target' }, 404);

		const pair = [from, target].sort();
		const reqTid = String((body && body.tid) || '').slice(0, 40);
		const id = String(now).padStart(14, '0') + '-' + randomId(4);
		const tid = round === 1 ? id : reqTid;

		let threadKey = '';
		let thread = null;
		if (round > 1) {
			if (!tid || !/^[0-9]{14}-[A-Za-z0-9_-]{1,16}$/.test(tid)) {
				return json({ ok: false, error: 'no_thread' }, 400);
			}
			threadKey = 'flowthread:' + tid;
			thread = await this.state.storage.get(threadKey);
			if (!thread || now - (thread.ts || 0) > FLOW_DAY_MS || thread.n < 1) {
				return json({ ok: false, error: 'no_thread' }, 400);
			}
			if (!Array.isArray(thread.pair) || thread.pair[0] !== pair[0] || thread.pair[1] !== pair[1]) {
				return json({ ok: false, error: 'bad_direction' }, 403);
			}
			if (thread.n >= FLOW_MAX_ROUND) return json({ ok: false, error: 'round_full' }, 403);
			if (round !== thread.n + 1) return json({ ok: false, error: 'bad_round' }, 400);
			if (thread.lastFrom && thread.lastFrom === from) return json({ ok: false, error: 'bad_direction' }, 403);
		} else {
			threadKey = 'flowthread:' + tid;
			thread = { n: 0, ts: now, pair, lastFrom: '' };
		}

		const list = await this.state.storage.list({ prefix: 'flow:' + target + ':' });
		const stale = [];
		let count = 0;
		for (const [key, v] of list) {
			if (!v || now - (v.ts || 0) > FLOW_TTL_MS) stale.push(key); else count++;
		}
		if (stale.length) await deleteKeys(this.state.storage, stale);
		if (count >= FLOW_MAX_PER_TAG) return json({ ok: false, error: 'full' }, 403);

		await this.state.storage.put(rlKey, { n: rl.n + 1, ts: rl.ts || now });
		if (ipKey && ipRl) await this.state.storage.put(ipKey, { n: ipRl.n + 1, ts: ipRl.ts || now });
		await this.state.storage.put(threadKey, { n: thread.n + 1, ts: thread.ts || now, pair, lastFrom: from });
		await this.state.storage.put('flow:' + target + ':' + id, { id, tid, c: cipher, from, dh, ts: now, r: round });
		return json({ ok: true, id, tid, to: target });
	}

	// ---- Room settings -------------------------------------------------------

	async loadMeta(channel) {
		const stored = await this.state.storage.get('meta:' + channel);
		return Object.assign({
			exists: false, closed: false, noShare: false, ttlHours: 0,
			emptySince: null, createdAt: Date.now()
		}, stored || {});
	}

	async saveMeta(channel, meta) {
		await this.state.storage.put('meta:' + channel, meta);
	}

	touchEmpty(channel) {
		this.loadMeta(channel).then((meta) => {
			if (!meta.exists) return;
			meta.emptySince = Date.now();
			return this.saveMeta(channel, meta);
		}).catch((e) => logEvent('touch-empty', e, 'error'));
	}

	// Owner actions. The secret is re-checked on every call.
	async handleOwnerOp(clientId, d) {
		const client = this.clients[clientId];
		if (!client || !client.channel || !isString(d.k)) return;
		const channel = client.channel;
		const meta = await this.loadMeta(channel);
		const node = await this.loadNode();
		if (!node.ownerHash || !isString(d.s) || !safeEqual(sha256Hex(d.s) || '', node.ownerHash)) return;

		if (d.k === 'noshare') {
			meta.noShare = !!d.v;
			await this.saveMeta(channel, meta);
			this.broadcastMemberList(channel);
		} else if (d.k === 'ttl') {
			// Any whole number of hours in range, so the buyer is not limited to
			// four preset choices.
			const v = Math.round(Number(d.v));
			if (!Number.isFinite(v) || v < TTL_MIN_HOURS || v > TTL_MAX_HOURS) return;
			meta.ttlHours = v;
			await this.saveMeta(channel, meta);
			this.broadcastMemberList(channel);
		} else if (d.k === 'close') {
			meta.closed = true;
			await this.saveMeta(channel, meta);
			this.clearMailbox(channel);
			const members = (this.channels[channel] || []).slice();
			delete this.channels[channel];
			for (const id of members) {
				const c = this.clients[id];
				if (c) {
					this.closeConnection(c.connection, 4410, 'room_closed');
					this.dropClient(id);
				}
			}
		}
	}

	// ---- Offline messages ----------------------------------------------------

	// The capacity check, the sweep of expired notes and the write are separate
	// awaits. Run unserialised, two notes arriving together could both pass the
	// "fewer than MAILBOX_MAX" check. One chain per Durable Object closes that.
	withMailboxLock(fn) {
		const run = this.mailboxChain.then(fn);
		this.mailboxChain = run.catch(() => null);
		return run;
	}

	// Answer one mailbox request. `r` echoes the client's request id so the
	// browser only treats the matching reply as the receipt for that note.
	mailboxReply(client, d, ok, e, id, kind) {
		if (!client || !client.shared) return;
		const wire = encryptMessage({ a: 'q', ok, e: e || null, i: id || null, r: (d && isString(d.i)) ? d.i.slice(0, 64) : null, k: kind || 'put' }, client.shared);
		if (wire) this.sendMessage(client.connection, wire);
	}

	async handleMailboxPut(clientId, d) {
		const client = this.clients[clientId];
		if (!client || !client.channel) return;
		const channel = client.channel;
		const reply = (ok, e, i) => this.mailboxReply(client, d, ok, e, i, 'put');

		if (!isString(d.m) || d.m.length > MAILBOX_MAX_CHARS) return reply(false, 'size');
		// Backstop for a connection that outlived its link: a visitor joined under an
		// older version, or the tag has been switched off or deleted since.
		if (client.tagId && !client.isOwner) {
			const live = await this.loadTag(client.tagId);
			if (!this.clients[clientId]) return;
			if (!live || !live.enabled || (Number(live.version) || 1) !== client.tagVersion) return reply(false, 'closed');
		}
		const others = (this.channels[channel] || []).filter((id) => id !== clientId && this.isClientInChannel(this.clients[id], channel));
		// Shared room: any other person in the room means "say it out loud". Doorbell
		// room: only the owner being online does, because other visitors cannot see
		// the message and a note is the only way it reaches the owner.
		const blocking = client.policy === 'doorbell' && !client.isOwner ? others.filter((id) => this.clients[id].isOwner) : others;
		if (blocking.length) return reply(false, 'online');

		let result;
		try {
			result = await this.withMailboxLock(async () => {
				const now = Date.now();
				const list = await this.state.storage.list({ prefix: 'mb:' + channel + ':' });
				const stale = [];
				let count = 0;
				for (const [key, v] of list) {
					if (!v || now - v.ts > MAILBOX_TTL_MS) stale.push(key); else count++;
				}
				if (stale.length) await deleteKeys(this.state.storage, stale);
				if (count >= MAILBOX_MAX) return { ok: false, e: 'full' };

				const id = String(now).padStart(14, '0') + '-' + generateClientId().slice(0, 8);
				await this.state.storage.put('mb:' + channel + ':' + id, { id, d: client.deviceId || '', m: d.m, ts: now });
				return { ok: true, id };
			});
		} catch (error) {
			logEvent('mailbox-put', error, 'error');
			return reply(false, 'error');
		}
		if (!result.ok) {
			reply(false, result.e);
			if (result.e === 'full') this.notifyMailboxFull(channel, client.tagId).catch(() => null);
			return;
		}
		// The receipt means "stored". Notification is a separate step after it
		// and never rolls the note back.
		reply(true, null, result.id);
		this.notifyMailbox(channel, client.tagId).catch(() => null);
	}

	// Only the node owner may read notes. Knowing the room name is not enough:
	// every visitor of a sticker knows it. `client.isOwner` is set by the
	// Worker from the owner secret at join, never from a client field.
	async deliverMailbox(clientId) {
		const client = this.clients[clientId];
		if (!client || !client.channel || !client.isOwner) return;
		const channel = client.channel;
		const items = await this.withMailboxLock(async () => {
			const now = Date.now();
			const list = await this.state.storage.list({ prefix: 'mb:' + channel + ':' });
			const out = [];
			const stale = [];
			for (const [key, v] of list) {
				if (!v || now - v.ts > MAILBOX_TTL_MS) { stale.push(key); continue; }
				if (v.d && v.d === client.deviceId) continue;
				out.push({ i: v.id, m: v.m, t: v.ts });
			}
			if (stale.length) await deleteKeys(this.state.storage, stale);
			return out;
		});
		if (items.length && this.clients[clientId]) {
			const wire = encryptMessage({ a: 'b', p: items }, client.shared);
			if (wire) this.sendMessage(client.connection, wire);
		}
	}

	// Reading never deletes. The owner removes a note explicitly (action 'k').
	// A visitor's request is refused, so a guest cannot empty the owner's box.
	async handleMailboxDelete(clientId, d) {
		const client = this.clients[clientId];
		if (!client || !client.channel || !isArray(d.p)) return;
		if (!client.isOwner) return this.mailboxReply(client, d, false, 'forbidden', null, 'del');
		const channel = client.channel;
		const ids = d.p.slice(0, 50).filter((id) => isString(id) && /^[0-9]{14}-[0-9a-f]{8}$/.test(id));
		// `d.d` names an earlier rotation period, `d.v` an earlier link version (after a
		// reset), of this connection's own tag. Either one scopes the delete to that room.
		const hasDay = (d.d !== undefined && d.d !== null) || (d.v !== undefined && d.v !== null);
		let prefixes = null;
		if (hasDay) {
			const hash = await this.historyRoomHash(client, d.d, d.v);
			if (!hash) return this.mailboxReply(client, d, false, 'forbidden', null, 'del');
			prefixes = ['mb:' + hash + '.', 'mb:' + hash + ':'];
		}
		const keys = hasDay ? [] : ids.map((id) => 'mb:' + channel + ':' + id);
		try {
			if (hasDay) {
				const wanted = new Set(ids);
				await this.withMailboxLock(async () => {
					const doomed = [];
					for (const prefix of prefixes) {
						const list = await this.state.storage.list({ prefix });
						for (const [key, v] of list) if (v && wanted.has(v.id)) doomed.push(key);
					}
					if (doomed.length) await deleteKeys(this.state.storage, doomed);
				});
			} else if (keys.length) await this.withMailboxLock(() => deleteKeys(this.state.storage, keys));
		} catch (error) {
			logEvent('mailbox-delete', error, 'error');
			return this.mailboxReply(client, d, false, 'error', null, 'del');
		}
		this.mailboxReply(client, d, true, null, null, 'del');
	}

	// The room hash of an earlier period of the tag this connection joined
	// through, or null when the connection is not the owner's, has no rotating
	// tag, or names a period outside the lookback window.
	async historyRoomHash(client, day, version) {
		if (!client || !client.isOwner || !client.tagId) return null;
		const hasDay = day !== undefined && day !== null;
		const hasVersion = version !== undefined && version !== null;
		if (hasDay && !Number.isInteger(day)) return null;
		if (hasVersion && !Number.isInteger(version)) return null;
		if (!hasDay && !hasVersion) return null;
		const tag = await this.loadTag(client.tagId);
		if (!tag) return null;
		const wantV = hasVersion ? version : (Number(tag.version) || 1);
		const wantD = hasDay ? day : null;
		const { list } = mailboxHistoryList(tag, Date.now());
		if (!list.some((p) => p.v === wantV && p.d === wantD)) return null;
		return sha256Hex(tagRoomName(tag.id, wantD, wantV));
	}

	// Earlier periods' notes for the owner. The Worker never learns a key: it
	// lists the ciphertext stored under each past period's room hash and the
	// owner's browser derives that period's key to read it.
	async handleMailboxHistory(clientId, d) {
		const client = this.clients[clientId];
		if (!client || !client.channel || !client.shared) return;
		const reply = (obj) => {
			const wire = encryptMessage(Object.assign({ a: 'h', r: isString(d.i) ? d.i.slice(0, 64) : null }, obj), client.shared);
			if (wire) this.sendMessage(client.connection, wire);
		};
		if (!client.isOwner) return reply({ ok: false, e: 'forbidden' });
		const now = Date.now();
		if (now - (client.lastHistoryAt || 0) < MAILBOX_HISTORY_COOLDOWN_MS) return reply({ ok: false, e: 'busy' });
		client.lastHistoryAt = now;
		if (!client.tagId) return reply({ ok: true, p: [], more: false });
		const tag = await this.loadTag(client.tagId);
		if (!tag) return reply({ ok: true, p: [], more: false });
		const { list, cut } = mailboxHistoryList(tag, now);
		// `c` continues an earlier request: the list is long, so it is read in slices.
		const start = Number.isInteger(d.c) && d.c > 0 ? Math.min(d.c, list.length) : 0;
		const periods = list.slice(start, start + MAILBOX_HISTORY_MAX_PROBES);
		const next = start + periods.length < list.length ? start + periods.length : null;
		let result;
		try {
			result = await this.withMailboxLock(async () => {
				const out = [];
				const stale = [];
				let total = 0;
				let itemsCut = false;
				for (const { v: ver, d: day } of periods) {
					const hash = sha256Hex(tagRoomName(tag.id, day, ver));
					const items = [];
					for (const prefix of ['mb:' + hash + '.', 'mb:' + hash + ':']) {
						const found = await this.state.storage.list({ prefix });
						for (const [key, v] of found) {
							if (!v || now - v.ts > MAILBOX_TTL_MS) { stale.push(key); continue; }
							if (v.d && v.d === client.deviceId) continue;
							if (total >= MAILBOX_HISTORY_MAX_ITEMS) { itemsCut = true; continue; }
							items.push({ i: v.id, m: v.m, t: v.ts });
							total++;
						}
					}
					if (items.length) out.push({ d: day, v: ver, n: items });
				}
				if (stale.length) await deleteKeys(this.state.storage, stale);
				return { out, itemsCut };
			});
		} catch (error) {
			logEvent('mailbox-history', error, 'error');
			return reply({ ok: false, e: 'error' });
		}
		// Why the picture may be incomplete: too many notes for one reply ('items';
		// the owner deletes some to see the rest), or rooms the bounds left out
		// ('periods'). Slices still to come are not a reason: the client asks again.
		const reason = result.itemsCut ? 'items' : (next === null && cut ? 'periods' : null);
		reply({ ok: true, p: result.out, more: !!reason, w: reason, next: result.itemsCut ? null : next });
	}

	// Delete every note left under the versions a reset retired (all their periods, under
	// every rotation setting in use within a note's lifetime). Returns true only when
	// every room that could hold a live note was covered.
	async purgeOldMailboxes(tag) {
		const { list, cut } = mailboxHistoryList(tag, Date.now(), { includeCurrentVersion: false });
		await this.withMailboxLock(async () => {
			const doomed = [];
			for (const { v: ver, d: day } of list) {
				const hash = sha256Hex(tagRoomName(tag.id, day, ver));
				for (const prefix of ['mb:' + hash + '.', 'mb:' + hash + ':']) {
					const found = await this.state.storage.list({ prefix });
					for (const key of found.keys()) doomed.push(key);
				}
			}
			await deleteKeys(this.state.storage, doomed);
		});
		return !cut;
	}

	clearMailbox(channel) {
		this.withMailboxLock(() => this.state.storage.list({ prefix: 'mb:' + channel + ':' })
			.then((list) => list.size ? deleteKeys(this.state.storage, [...list.keys()]) : null))
			.catch((e) => logEvent('clear-mailbox', e, 'error'));
	}

	// ---- Notifications -------------------------------------------------------
	// Only room-hash prefixes and metadata are ever sent. Never a password,
	// never message content.

	async resolveNotify() {
		let node = null;
		try { node = await this.state.storage.get('node'); } catch (e) { /* fall back to env */ }
		const env = this.env || {};
		// A saved address is checked again at send time: one saved by an older
		// version, before private addresses were refused, must not keep working.
		const saved = node && node.notifyUrl && parseNotifyUrl(node.notifyUrl) ? node.notifyUrl : '';
		const url = saved || String(env.NOTIFY_WEBHOOK_URL || env.MAIL_WEBHOOK_URL || '').trim();
		return { url, copy: resolveNotifyCopy(node, env) };
	}

	async tagLabel(tagId) {
		if (!tagId) return '';
		const tag = await this.loadTag(tagId);
		const label = String((tag && tag.label) || '').trim().slice(0, 40);
		// Older tags were created with a generic placeholder label. Treat it as
		// unnamed so the alert falls back to the identifying room hash.
		if (['my tag', '我的标签', 'mi etiqueta', 'mon étiquette', 'mein tag'].includes(label.toLowerCase())) return '';
		return label;
	}

	async notifyMailbox(channel, tagId) {
		const { url: hookUrl, copy } = await this.resolveNotify();
		if (!hookUrl) return;
		const key = 'm:' + channel;
		const now = Date.now();
		if (now - (this.lastNotifyAt[key] || 0) < MAIL_NOTIFY_COOLDOWN_MS) return;
		this.lastNotifyAt[key] = now;
		const label = await this.tagLabel(tagId);
		const short = String(channel).slice(0, 8);
		const text = copy.mail(label, short);
		const title = copy.mailTitle(label);
		try {
			const task = sendNotify(hookUrl, text, title).catch((e) => logEvent('notify-mailbox', e, 'error'));
			if (this.state && typeof this.state.waitUntil === 'function') this.state.waitUntil(task);
		} catch (error) {
			logEvent('notify-mailbox', error, 'error');
		}
	}

	// One alert per hour when visitors are being turned away because the box
	// is full. No message content, same channel as the other alerts.
	async notifyMailboxFull(channel, tagId) {
		const { url: hookUrl, copy } = await this.resolveNotify();
		if (!hookUrl) return;
		const key = 'f:' + channel;
		const now = Date.now();
		if (now - (this.lastNotifyAt[key] || 0) < MAIL_FULL_NOTIFY_COOLDOWN_MS) return;
		this.lastNotifyAt[key] = now;
		const label = await this.tagLabel(tagId);
		const short = String(channel).slice(0, 8);
		const text = copy.full(label, short);
		const title = copy.fullTitle(label);
		try {
			const task = sendNotify(hookUrl, text, title).catch((e) => logEvent('notify-mailbox-full', e, 'error'));
			if (this.state && typeof this.state.waitUntil === 'function') this.state.waitUntil(task);
		} catch (error) {
			logEvent('notify-mailbox-full', error, 'error');
		}
	}

	async notifyRoomEntry(channel, tagId) {
		const { url: hookUrl, copy } = await this.resolveNotify();
		if (!hookUrl) return;
		const now = Date.now();
		if (now - (this.lastNotifyAt[channel] || 0) < NOTIFY_COOLDOWN_MS) return;
		this.lastNotifyAt[channel] = now;
		const label = await this.tagLabel(tagId);
		const short = String(channel).slice(0, 8);
		const text = copy.tap(label, short);
		const title = copy.tapTitle(label);
		try {
			const task = sendNotify(hookUrl, text, title).catch((e) => logEvent('notify-room-entry', e, 'error'));
			if (this.state && typeof this.state.waitUntil === 'function') this.state.waitUntil(task);
		} catch (error) {
			logEvent('notify-room-entry', error, 'error');
		}
	}

	notifyReport(room, reason) {
		const hookUrl = this.env && this.env.REPORT_WEBHOOK_URL;
		if (!hookUrl) return;
		try {
			const task = fetch(hookUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					content: `Abuse report for room #${String(room).slice(0, 8)}`,
					reason: String(reason || '').slice(0, 200)
				})
			}).catch(() => null);
			if (this.state && typeof this.state.waitUntil === 'function') this.state.waitUntil(task);
		} catch (error) {
			logEvent('notify-report', error, 'error');
		}
	}

	// ---- Message relay -------------------------------------------------------

	handleClientMessage(clientId, decrypted) {
		if (!isString(decrypted.p) || !isString(decrypted.c) || !this.clients[clientId].channel) {
			return;
		}

		try {
			const channel = this.clients[clientId].channel;
			const targetClient = this.clients[decrypted.c];

			if (this.isClientInChannel(targetClient, channel) && this.canReach(this.clients[clientId], targetClient)) {
				const messageObj = { a: 'c', p: decrypted.p, c: clientId };
				const encrypted = encryptMessage(messageObj, targetClient.shared);
				if (!encrypted) return;
				this.sendMessage(targetClient.connection, encrypted);
				messageObj.p = null;
			}
		} catch (error) {
			logEvent('message-client', [clientId, error], 'error');
		}
	}

	handleChannelMessage(clientId, decrypted) {
		if (!isObject(decrypted.p) || !this.clients[clientId].channel) {
			return;
		}

		try {
			const channel = this.clients[clientId].channel;
			const sender = this.clients[clientId];
			const validMembers = Object.keys(decrypted.p).filter(member => {
				const targetClient = this.clients[member];
				return isString(decrypted.p[member]) && this.isClientInChannel(targetClient, channel) && this.canReach(sender, targetClient);
			});

			let delivered = 0;
			for (const member of validMembers) {
				const targetClient = this.clients[member];
				const messageObj = { a: 'c', p: decrypted.p[member], c: clientId };
				const encrypted = encryptMessage(messageObj, targetClient.shared);
				if (!encrypted) continue;
				this.sendMessage(targetClient.connection, encrypted);
				delivered++;
				messageObj.p = null;
			}
			// A visitor of a doorbell tag asked for a receipt: "delivered" means
			// the owner's connection got it; "absent" means the owner was gone by
			// the time it arrived, and the visitor's browser then leaves it as a
			// note instead (it alone can seal a note the owner can open later).
			if (isString(decrypted.i) && sender && sender.policy === 'doorbell' && !sender.isOwner) {
				this.mailboxReply(sender, decrypted, delivered > 0, delivered > 0 ? null : 'absent', null, 'msg');
			}
		} catch (error) {
			logEvent('message-channel', [clientId, error], 'error');
		}
	}

	broadcastMemberList(channel) {
		try {
			const members = this.channels[channel];
			if (!members) return;

			this.loadMeta(channel).then(async (meta) => {
				const live = this.channels[channel];
				if (!live) return;

				// Tag details, so the client can show the tag label and its expiry.
				let tagInfo = null;
				const sample = live.map(id => this.clients[id]).find(c => c && c.tagId);
				if (sample) {
					const tag = await this.loadTag(sample.tagId);
					if (tag) {
						tagInfo = {
							id: tag.id,
							label: tag.label,
							mode: tag.mode,
							validDays: tag.validDays,
							dayIndex: currentDayIndex(tag),
							policy: tagPolicy(tag)
						};
					}
				}

				for (const member of live) {
					const client = this.clients[member];
					if (this.isClientInChannel(client, channel)) {
						const messageObj = {
							a: 'l',
							// In a doorbell room a visitor is told about the owner only.
							p: live.filter((value) => value !== member && this.canSee(client, this.clients[value])),
							s: member,
							ow: !!client.isOwner,
							nc: !!client.justClaimed,
							ns: !!meta.noShare,
							ttl: meta.ttlHours || 0,
							tg: tagInfo
						};
						const encrypted = encryptMessage(messageObj, client.shared);
						if (encrypted) this.sendMessage(client.connection, encrypted);
					}
				}
			}).catch((error) => logEvent('broadcast-member-list', error, 'error'));
		} catch (error) {
			logEvent('broadcast-member-list', error, 'error');
		}
	}

	// Doorbell rooms: an owner sees everyone, a visitor sees only owners. Every
	// shared (or classic) room is unchanged: everyone sees everyone.
	canSee(viewer, other) {
		if (!viewer || !other) return false;
		if (viewer.policy !== 'doorbell' || viewer.isOwner) return true;
		return !!other.isOwner;
	}

	// May `from` send to `to`? In a doorbell room a visitor can only reach an
	// owner; an owner can reach anyone. Applies to key exchange and messages alike,
	// so a modified client that guesses another visitor's id still gets nowhere.
	canReach(from, to) {
		if (!from || !to) return false;
		if (from.policy !== 'doorbell' || from.isOwner) return true;
		return !!to.isOwner;
	}

	applyPolicyToLive(tag) {
		const channels = new Set();
		for (const id of Object.keys(this.clients)) {
			const c = this.clients[id];
			if (c && c.tagId === tag.id && c.channel) {
				c.policy = tagPolicy(tag);
				channels.add(c.channel);
			}
		}
		for (const channel of channels) this.broadcastMemberList(channel);
	}

	isClientInChannel(client, channel) {
		return (
			client &&
			client.connection &&
			client.shared &&
			client.channel &&
			client.channel === channel
		) ? true : false;
	}

	sendMessage(connection, message) {
		try {
			if (connection.readyState === 1) {
				connection.send(message);
			}
		} catch (error) {
			logEvent('sendMessage', error, 'error');
		}
	}

	closeConnection(connection, code, reason) {
		try {
			if (code) connection.close(code, reason || '');
			else connection.close();
		} catch (error) {
			logEvent('closeConnection', error, 'error');
		}
	}

	// End the live connections of one tag's visitors. `currentVersion` null means
	// everyone on the tag; otherwise only connections that joined under another
	// version. Owner connections are never closed here.
	disconnectTagVisitors(tagId, currentVersion, code, reason) {
		const touched = new Set();
		for (const clientId of Object.keys(this.clients)) {
			const entry = this.clients[clientId];
			if (!entry || entry.tagId !== tagId || entry.isOwner) continue;
			if (currentVersion != null && entry.tagVersion === currentVersion) continue;
			const channel = entry.channel;
			this.closeConnection(entry.connection, code, reason);
			this.dropClient(clientId);
			if (channel && this.channels[channel]) {
				const members = this.channels[channel];
				const idx = members.indexOf(clientId);
				if (idx >= 0) members.splice(idx, 1);
				if (members.length === 0) { delete this.channels[channel]; this.touchEmpty(channel); } else touched.add(channel);
			}
		}
		for (const channel of touched) {
			try { this.broadcastMemberList(channel); } catch (error) { logEvent('tag-disconnect', error, 'error'); }
		}
	}

	disconnectAll(code, reason) {
		for (const clientId of Object.keys(this.clients)) {
			const entry = this.clients[clientId];
			if (!entry) continue;
			try { this.closeConnection(entry.connection, code, reason); } catch (e) { /* ignore */ }
			this.dropClient(clientId);
		}
		this.channels = {};
	}

	async cleanupOldConnections() {
		const seenThreshold = getTime() - this.config.seenTimeout;
		const clientsToRemove = [];

		for (const clientId in this.clients) {
			if (this.clients[clientId].seen < seenThreshold) {
				clientsToRemove.push(clientId);
			}
		}

		for (const clientId of clientsToRemove) {
			try {
				logEvent('connection-seen', clientId, 'debug');
				const entry = this.clients[clientId];
				if (entry && entry.channel && this.channels[entry.channel]) {
					const members = this.channels[entry.channel];
					const idx = members.indexOf(clientId);
					if (idx >= 0) members.splice(idx, 1);
					if (members.length === 0) delete this.channels[entry.channel];
				}
				if (entry) entry.connection.close();
				this.dropClient(clientId);
				if (entry && entry.channel && this.channels[entry.channel] === undefined) this.touchEmpty(entry.channel);
			} catch (error) {
				logEvent('connection-seen', error, 'error');
			}
		}

		return clientsToRemove.length;
	}
}
