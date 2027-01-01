// The nickname is remembered on this device only (localStorage), so tapping a
// tag again — or opening the login page — does not hand out a fresh random
// "Guest_XXXX" every time. Nothing is sent anywhere: a different phone knows
// nothing about it, by design (there are no accounts).

const NAME_LS = 'nc_display_name';
export const MAX_NAME = 15;

export function getSavedName() {
	try {
		const v = (localStorage.getItem(NAME_LS) || '').trim().slice(0, MAX_NAME);
		return v;
	} catch (e) {
		return '';
	}
}

export function saveName(name) {
	const v = String(name || '').trim().slice(0, MAX_NAME);
	if (!v) return false;
	try {
		localStorage.setItem(NAME_LS, v);
		return true;
	} catch (e) {
		return false;
	}
}

// The name a visitor enters a tag room with: the remembered one, or a random guest.
export function entryName() {
	return getSavedName() || 'Guest_' + Math.random().toString(36).slice(2, 6).toUpperCase();
}
