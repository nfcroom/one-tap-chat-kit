// Room key material, owner proof and offline-message crypto.
//
// From the room name + password the browser derives, with PBKDF2:
//   - rid     : a room identity the server can store (one-way, password never leaves)
//   - mailKey : an AES-GCM key for offline messages (never leaves the browser)
// Both come from one derivation, so they cost one slow step on join.

const enc = new TextEncoder();
const dec = new TextDecoder();

function hex(bytes) {
	return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}
function b64(bytes) {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
	return btoa(s);
}
function unb64(str) {
	const bin = atob(str);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export async function deriveRoomMaterial(room, password) {
	const base = await crypto.subtle.importKey('raw', enc.encode(password || ''), 'PBKDF2', false, ['deriveBits']);
	const bits = new Uint8Array(await crypto.subtle.deriveBits({
		name: 'PBKDF2',
		hash: 'SHA-256',
		iterations: 100000,
		salt: enc.encode('nfc-room-v4|' + room)
	}, base, 512));
	const mailKey = await crypto.subtle.importKey('raw', bits.slice(32, 64), 'AES-GCM', false, ['encrypt', 'decrypt']);
	return { rid: hex(bits.slice(0, 32)), mailKey };
}

// Offline messages are only offered with a password long enough to resist guessing.
export const MAILBOX_MIN_PASSWORD = 8;

export async function sealMail(key, obj) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
	return b64(iv) + '|' + b64(ct);
}

export async function openMail(key, blob) {
	const [iv, ct] = String(blob).split('|');
	const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
	return JSON.parse(dec.decode(plain));
}

// ---- Owner secret: proves "I created this room" to the server -------------
// One owner secret per browser: it proves "I own this node", so the same phone
// can create any number of rooms on it.
function ownerKey() { return 'nfc_owner_node'; }

export function getOwnerSecret() {
	try { return localStorage.getItem(ownerKey()) || null; } catch (e) { return null; }
}
export function saveOwnerSecret(secret) {
	try { localStorage.setItem(ownerKey(), secret); } catch (e) { /* private mode */ }
}
export function newOwnerSecret() {
	const bytes = crypto.getRandomValues(new Uint8Array(18));
	return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function isValidOwnerSecret(s) {
	return typeof s === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(s);
}

// A random id for this browser, so the server never hands you your own
// offline message back if you rejoin before the other person does.
export function getDeviceId() {
	try {
		let id = localStorage.getItem('nfc_device');
		if (!id) {
			id = hex(crypto.getRandomValues(new Uint8Array(8)));
			localStorage.setItem('nfc_device', id);
		}
		return id;
	} catch (e) {
		return hex(crypto.getRandomValues(new Uint8Array(8)));
	}
}
