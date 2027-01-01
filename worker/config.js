// Storage layout for the single Durable Object that backs a node.
//
// Everything lives in one DO so a buyer deploys exactly one thing. Keys are
// prefixed by kind so a list() with a prefix is cheap and never mixes types.
//
//   node            : { ownerHash, resetToken, disabled, createdAt }
//   tag:<id>        : tag registry entry (see DEFAULT_TAG)
//   tagmeta:<id>    : last room activity per tag, used for expiry cleanup
//   brand           : owner-configured branding
//   report:<ts>-<id>: abuse reports (metadata only, never message content)
//   meta:<channel>  : per-room settings
//   mb:<channel>:<id>: offline message ciphertext

export const DEFAULT_TAG = {
	id: '',
	label: '',
	// fixed  : one room forever
	// daily  : a new room every rotationHours (default 24)
	// weekly : a new room every 168 hours
	mode: 'daily',
	rotationHours: 24,
	// How many days a derived room stays joinable after its window opened.
	// 0 means "no expiry". This is the buyer-facing "valid for N days" setting.
	validDays: 1,
	// Minutes east of UTC, so "today" matches the buyer's local midnight.
	tzOffsetMinutes: 0,
	// Local hour at which the day rolls over.
	rotateHour: 0,
	enabled: true,
	createdAt: 0,
	// Optional cap on how many people may be in a derived room at once.
	maxMembers: 0,
	// Link version. tagKey is derived from the owner's seed + tagId + version,
	// so version+1 invalidates a printed sticker without a new random key.
	version: 1,
	// Public key used for "owner only" notes. Never a secret.
	ownerPub: '',
	// Business hours in the owner's timezone, minutes from local midnight.
	// null/null means always open.
	openFrom: null,
	openTo: null
};

// Bounds so a mistyped admin value cannot produce absurd behaviour.
export const LIMITS = {
	rotationHoursMin: 1,
	rotationHoursMax: 24 * 365,
	validDaysMax: 3650,
	tzOffsetMax: 14 * 60,
	rotateHourMax: 23,
	labelMax: 40,
	maxMembersMax: 1000,
	versionMax: 1000,
	// A tag id is public and appears in URLs, so keep it short but unguessable.
	tagIdPattern: /^[A-Za-z0-9_-]{6,24}$/,
	ownerPubPattern: /^[A-Za-z0-9_-]{40,120}$/
};

export function sanitizeTagInput(input, existing) {
	const base = Object.assign({}, DEFAULT_TAG, existing || {});
	const out = Object.assign({}, base);

	if (typeof input.label === 'string') out.label = input.label.trim().slice(0, LIMITS.labelMax);

	// Who can see whom inside the tag's room. 'doorbell': visitors only ever see
	// and write to the owner. 'shared': everyone sees everyone (the old behaviour).
	// A tag with no policy field is shared, so tags already sold keep working.
	if (input.policy === 'doorbell' || input.policy === 'shared') out.policy = input.policy;

	if (typeof input.mode === 'string' && ['fixed', 'daily', 'weekly'].includes(input.mode)) {
		out.mode = input.mode;
	}

	if (input.rotationHours !== undefined) {
		const v = Math.round(Number(input.rotationHours));
		if (Number.isFinite(v)) out.rotationHours = Math.min(LIMITS.rotationHoursMax, Math.max(LIMITS.rotationHoursMin, v));
	}
	if (out.mode === 'fixed') out.rotationHours = 0;
	if (out.mode === 'weekly') out.rotationHours = 168;

	if (input.validDays !== undefined) {
		const v = Math.round(Number(input.validDays));
		if (Number.isFinite(v)) out.validDays = Math.min(LIMITS.validDaysMax, Math.max(0, v));
	}

	if (input.tzOffsetMinutes !== undefined) {
		const v = Math.round(Number(input.tzOffsetMinutes));
		if (Number.isFinite(v)) out.tzOffsetMinutes = Math.min(LIMITS.tzOffsetMax, Math.max(-LIMITS.tzOffsetMax, v));
	}

	if (input.rotateHour !== undefined) {
		const v = Math.round(Number(input.rotateHour));
		if (Number.isFinite(v)) out.rotateHour = Math.min(LIMITS.rotateHourMax, Math.max(0, v));
	}

	if (input.enabled !== undefined) out.enabled = !!input.enabled;

	if (input.maxMembers !== undefined) {
		const v = Math.round(Number(input.maxMembers));
		if (Number.isFinite(v)) out.maxMembers = Math.min(LIMITS.maxMembersMax, Math.max(0, v));
	}

	if (input.version !== undefined) {
		const v = Math.round(Number(input.version));
		if (Number.isFinite(v)) out.version = Math.min(LIMITS.versionMax, Math.max(1, v));
	}
	if (typeof input.ownerPub === 'string' && LIMITS.ownerPubPattern.test(input.ownerPub.trim())) {
		out.ownerPub = input.ownerPub.trim();
	}

	for (const key of ['openFrom', 'openTo']) {
		if (input[key] === null || input[key] === '') out[key] = null;
		else if (input[key] !== undefined) {
			const v = Math.round(Number(input[key]));
			if (Number.isFinite(v)) out[key] = Math.min(24 * 60, Math.max(0, v));
		}
	}

	return out;
}

// The day index a tag is currently in. Every phone derives its room from this
// number, so it must be computed identically everywhere.
//
// The buyer's timezone and rollover hour are applied first, so a room does not
// split in the middle of the buyer's working day just because UTC rolled over.
export function currentDayIndex(tag, nowMs) {
	const now = nowMs === undefined ? Date.now() : nowMs;
	if (!tag || tag.mode === 'fixed' || !tag.rotationHours) return null;
	const periodMs = tag.rotationHours * 3600 * 1000;
	const offsetMs = (Number(tag.tzOffsetMinutes) || 0) * 60000;
	const rotateMs = (Number(tag.rotateHour) || 0) * 3600 * 1000;
	return Math.floor((now + offsetMs - rotateMs) / periodMs);
}

export function validPeriods(tag, validDays) {
	const hours = Number(tag && tag.rotationHours) || 24;
	if (hours >= 24) return validDays;
	const legacy = validDays * Math.max(1, Math.round(24 / hours));
	return Math.max(legacy, Math.ceil((validDays * 24) / hours));
}

// Is a claimed day index still inside the tag's validity window?
// validDays is a number of DAYS for rotations shorter than a day, and a number of
// rotation periods for a day or longer:
//   - daily (24 h): validDays=1 means "today's room only";
//   - 6 h rotation: validDays=1 keeps the last 4 rooms (24 h);
//   - 7 h rotation (does not divide 24): validDays=1 keeps 4 rooms (28 h),
//     rounded UP so a room never disappears earlier than the owner expects;
//   - weekly / 48 h / ...: validDays counts periods (1 = this week's room).
// Anything accepted by earlier versions is still accepted: the allowance is the
// larger of the old rounded value and the exact one.
export function isDayIndexValid(tag, dayIndex, nowMs) {
	const now = nowMs === undefined ? Date.now() : nowMs;
	if (!tag) return false;
	if (tag.mode === 'fixed') return true;
	// A rotating tag always names a real period. A missing, fractional, negative
	// or non-numeric index is never valid: it would map to an undated room that
	// ignores rotation and the validity window.
	if (typeof dayIndex !== 'number' || !Number.isInteger(dayIndex) || dayIndex < 0) return false;

	const current = currentDayIndex(tag, now);
	if (dayIndex > current) return false;            // a future window: not yet

	const validDays = Number(tag.validDays) || 0;
	if (validDays <= 0) return true;                 // 0 = never expires

	const periodsBack = current - dayIndex;
	return periodsBack < validPeriods(tag, validDays);
}

// Business hours are checked on the server with the owner's timezone, so a
// forwarded sticker link cannot be used outside opening time. null = 24/7.
export function isTagOpen(tag, nowMs) {
	if (!tag || tag.openFrom === null || tag.openTo === null ||
		tag.openFrom === undefined || tag.openTo === undefined) return true;
	const from = Number(tag.openFrom);
	const to = Number(tag.openTo);
	if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return true;
	const offsetMs = (Number(tag.tzOffsetMinutes) || 0) * 60000;
	const local = new Date((nowMs === undefined ? Date.now() : nowMs) + offsetMs);
	const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
	return from < to ? (minute >= from && minute < to) : (minute >= from || minute < to);
}

// The room name a tag maps to for a given day index. The server needs this to
// verify that a client claiming tag X is really asking for X's room, and to
// stop a stranger from squatting a name that belongs to a registered tag.
export function tagRoomName(tagId, dayIndex, version) {
	const v = Number(version) || 1;
	// Version 1 keeps the old room name so stickers already written stay valid.
	if (v === 1) {
		if (dayIndex === null || dayIndex === undefined) return 'T' + tagId;
		return 'T' + tagId + '-' + dayIndex;
	}
	if (dayIndex === null || dayIndex === undefined) return 'T' + tagId + '-v' + v;
	return 'T' + tagId + '-v' + v + '-' + dayIndex;
}

// How many simultaneous connections one network address may hold. The default
// is plenty for a table of friends; a venue where many phones share one public
// address (a cafe, a trade-show Wi-Fi) can raise it with the MAX_CONN_PER_IP
// variable. Bounded so a typo can neither lock everybody out nor remove the cap.
export const DEFAULT_CONN_PER_IP = 60;
export function perIpConnLimit(env) {
	const raw = Number(env && env.MAX_CONN_PER_IP);
	if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_CONN_PER_IP;
	return Math.min(250, Math.max(10, Math.floor(raw)));
}

// Brand defaults. These are deliberately generic: a buyer who never opens the
// admin panel still gets a neutral, non-attributed node.
export const DEFAULT_BRAND = {
	name: 'Private Chat',
	shortName: 'Chat',
	tagline: 'Tap to open a private, end-to-end encrypted room.',
	footer: '',
	accentColor: '',
	logoUrl: '',
	aboutTitle: 'What is this?',
	aboutBody: 'A private, end-to-end encrypted chat room. Messages are encrypted on your device and the server only relays ciphertext, so it never sees what you write.',
	contactEmail: '',
	privacyUrl: '',
	termsUrl: '',
	pinnedServerKeyFingerprint: ''
};

const BRAND_MAX_LEN = 400;
const BRAND_KEYS = Object.keys(DEFAULT_BRAND);

export function sanitizeBrand(input, existing) {
	const base = Object.assign({}, DEFAULT_BRAND, existing || {});
	const out = Object.assign({}, base);
	if (!input || typeof input !== 'object') return out;
	for (const key of BRAND_KEYS) {
		const v = input[key];
		if (typeof v !== 'string') continue;
		out[key] = v.trim().slice(0, BRAND_MAX_LEN);
	}
	return out;
}
