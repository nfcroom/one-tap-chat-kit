// Owner's independent master seed.
//
// tagKey is derived from this seed + tagId + version, NOT from the claim token
// or the owner secret. Keeping the two roots separate means:
//   - losing/rotating the owner secret never invalidates printed stickers;
//   - leaking the claim token never lets anyone derive every table key.
//
// The seed never leaves the browser and is never sent to a Worker. Only the
// encrypted backup file contains it.

const SEED_KEY = 'nfc_master_seed';
let memSeed = null;

function b64url(bytes) {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isValidMasterSeed(value) {
	return typeof value === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(value);
}

export function hasMasterSeed() {
	try { return isValidMasterSeed(localStorage.getItem(SEED_KEY)); } catch (e) { return false; }
}

export function getMasterSeed() {
	try {
		let seed = localStorage.getItem(SEED_KEY);
		if (isValidMasterSeed(seed)) return seed;
		seed = b64url(crypto.getRandomValues(new Uint8Array(32)));
		localStorage.setItem(SEED_KEY, seed);
		return seed;
	} catch (e) {
		if (!memSeed) memSeed = b64url(crypto.getRandomValues(new Uint8Array(32)));
		return memSeed;
	}
}

export function setMasterSeed(seed) {
	if (!isValidMasterSeed(seed)) return false;
	try { localStorage.setItem(SEED_KEY, seed); return true; } catch (e) { return false; }
}
