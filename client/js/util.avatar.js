// Avatar utilities.
// - Other people always get a deterministic illustration from their nickname.
// - Only your own avatar is controlled by Settings: illustration (default) or
//   one of 12 bundled AI-generated sample photos, with gender + "shuffle".
// 头像工具：
// - 他人头像始终由昵称生成插画，不受本机设置影响。
// - 设置里只控制「我的头像」：默认插画；可选 12 张内置 AI 示例照片，并按性别挑选/换一张。
import * as dicebearCore from '@dicebear/core';
import * as dicebearMicah from '@dicebear/micah';

const bgColors = ["f87171", "fb923c", "09acf4", "fb923c", "f472b6", "a78bfa", "34d399"];
const PHOTO_GROUPS = {
	male: ['01', '02', '03', '04', '05', '06'],
	female: ['07', '08', '09', '10', '11', '12']
};
const SELF_SENTINEL = '__self__';

function hashString(str) {
	let hash = 0;
	for (let i = 0; i < str.length; i++) hash = str.charCodeAt(i) + ((hash << 5) - hash);
	return Math.abs(hash);
}

function pickColor(seed) {
	return bgColors[hashString(seed) % bgColors.length];
}

function readSettings() {
	try {
		return JSON.parse(localStorage.getItem('settings') || '{}') || {};
	} catch {
		return {};
	}
}

function writeSettings(patch) {
	try {
		const settings = { ...readSettings(), ...patch };
		delete settings.avatarStyle; // legacy global switch is no longer used
		localStorage.setItem('settings', JSON.stringify(settings));
	} catch { /* storage unavailable — in-memory defaults still work */ }
}

// 'illustration' (default) or 'photo'
export function getAvatarMode() {
	return readSettings().avatarMode === 'photo' ? 'photo' : 'illustration';
}

export function setAvatarMode(mode) {
	writeSettings({ avatarMode: mode === 'photo' ? 'photo' : 'illustration' });
}

// 'female' (default) or 'male' — only applies to your own photo avatar
export function getAvatarGender() {
	return readSettings().avatarGender === 'male' ? 'male' : 'female';
}

export function setAvatarGender(gender) {
	writeSettings({ avatarGender: gender === 'male' ? 'male' : 'female' });
}

export function getAvatarPhotoIndex() {
	const n = Number(readSettings().avatarPhotoIndex);
	return Number.isInteger(n) && n >= 0 && n < 6 ? n : 0;
}

// Rotate within the selected gender pool so a name never gets a mismatched photo.
export function nextAvatarPhoto() {
	const next = (getAvatarPhotoIndex() + 1) % 6;
	writeSettings({ avatarPhotoIndex: next });
	refreshAllAvatars();
	return next;
}

function currentSelfName() {
	try {
		if (typeof window === 'undefined' || typeof window.__ncGetActiveRoom !== 'function') return '';
		return window.__ncGetActiveRoom()?.myUserName || '';
	} catch {
		return '';
	}
}

function isSelfName(name) {
	if (name === SELF_SENTINEL) return true;
	const self = currentSelfName();
	return !!self && name === self;
}

function escapeAttr(value) {
	return (value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Bundled sample photo for your own avatar only.
function createSelfPhotoHTML() {
	const group = PHOTO_GROUPS[getAvatarGender()];
	const file = group[getAvatarPhotoIndex()];
	const src = './avatars/' + file + '.webp';
	const alt = currentSelfName() || 'My avatar';
	return '<img class="avatar-photo" src="' + src + '" alt="' + escapeAttr(alt) + '" loading="lazy">';
}

// Illustration for other people (and for you when illustration mode is selected).
function createIllustrationSVG(userName) {
	return dicebearCore.createAvatar(dicebearMicah, {
		seed: userName,
		baseColor: ["f7e1c3", "f9c9b6", "f2d6cb", "f8ce8e", "eac393"],
		backgroundColor: [pickColor(userName)]
	}).toString();
}

// What OTHER people see for this nickname: always the illustration, never a photo.
export function createOthersViewSVG(userName) {
	return createIllustrationSVG(userName || '');
}

// Public API — signature unchanged, all call sites keep working.
export function createAvatarSVG(userName, isSelf = false) {
	const name = userName || '';
	const self = isSelf || name === SELF_SENTINEL || isSelfName(name);
	if (self && getAvatarMode() === 'photo') return createSelfPhotoHTML();
	return createIllustrationSVG(name === SELF_SENTINEL ? 'me' : name);
}

let lastSelfName = '';

// Re-render avatars in place after a setting change. Only your own avatar
// changes; other members stay deterministic from their nicknames.
export function refreshAllAvatars() {
	const selfName = currentSelfName();
	const nodes = document.querySelectorAll('.avatar[data-avatar-name]');
	nodes.forEach(el => {
		let name = el.getAttribute('data-avatar-name') || '';
		const markedSelf = el.dataset.avatarSelf === 'true' || el.dataset.avatarPreview === 'self';
		if (!markedSelf && el.getAttribute('data-avatar-self') !== 'false' && selfName && name === lastSelfName && name !== selfName) {
			el.setAttribute('data-avatar-name', selfName);
			name = selfName;
		}
		if (name === SELF_SENTINEL && selfName && !markedSelf) {
			el.setAttribute('data-avatar-name', selfName);
			name = selfName;
		}
		const self = markedSelf || (el.getAttribute('data-avatar-self') !== 'false' && selfName && name === selfName);
		const html = createAvatarSVG(name, self).replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
		el.innerHTML = html;
	});
	lastSelfName = selfName;
}

if (typeof window !== 'undefined') {
	window.addEventListener('avatarStyleChange', refreshAllAvatars);
}
