import { t } from './util.i18n.js';
import { showAlert } from './util.dialog.js';

// White-label brand configuration.
//
// Everything the buyer sees that used to be hard-coded to the original author's
// brand now comes from here. The values are resolved in this order:
//   1. what the node owner saved in the admin panel (served at /api/brand),
//   2. dist/brand.json, which the build writes with neutral defaults,
//   3. the neutral fallbacks in this file.
//
// The buyer never has to fill anything in at deploy time: a fresh node works
// with neutral text, and the owner renames it afterwards from the admin panel
// without redeploying or rewriting any NFC tag.

const NEUTRAL = {
	name: 'Private Chat',
	shortName: 'Chat',
	tagline: 'Tap to open a private, end-to-end encrypted room.',
	footer: '',
	accentColor: '',
	logoUrl: '',
	// Shown in the "what is this" help block. Keep it generic so it does not
	// name any vendor.
	aboutTitle: 'What is this?',
	aboutBody: 'A private, end-to-end encrypted chat room. Messages are encrypted on your device and the server only relays ciphertext, so it never sees what you write.',
	// Contact shown to visitors for abuse reports. Empty means "use the report
	// button", which is the recommended setup.
	contactEmail: '',
	privacyUrl: '',
	termsUrl: '',
	// Optional build-time pin for the server signing key (see NodeCrypt).
	pinnedServerKeyFingerprint: ''
};

let current = Object.assign({}, NEUTRAL);
let loaded = false;
const listeners = [];

// WCAG relative luminance of a #rgb / #rrggbb(aa) colour -> '#000' or '#fff' for text on top of it.
export function readableOnAccent(hex) {
	let h = String(hex || '').replace('#', '');
	if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
	const n = parseInt(h.slice(0, 6), 16);
	if (!Number.isFinite(n) || h.length < 6) return '#fff';
	const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
	const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	// UI labels are bold and large: white is kept whenever it reaches 3:1, which keeps system blue white.
	return (1.05 / (L + 0.05)) >= 3 ? '#fff' : '#000';
}

// A very dark brand colour (navy, near-black) is fine on a light page but vanishes
// on the dark surface: links, focus rings and active states would be unreadable.
// In dark mode lift such a colour toward white until it reaches 3:1 against the
// dark surface (#1c1c1e). Colours that already read well are returned unchanged.
export function accentForDark(hex) {
	let h = String(hex || '').replace('#', '');
	if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
	if (h.length < 6 || !/^[0-9a-fA-F]{6}/.test(h)) return hex;
	let c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
	const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
	const lum = (a) => 0.2126 * lin(a[0]) + 0.7152 * lin(a[1]) + 0.0722 * lin(a[2]);
	const need = 3 * (0.0116 + 0.05) - 0.05;      // 3:1 against #1c1c1e
	let lifted = false;
	for (let i = 0; i < 30 && lum(c) < need; i++) {
		c = c.map((v) => Math.round(v + (255 - v) * 0.12));
		lifted = true;
	}
	return lifted ? '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('') : hex;
}

function prefersDark() {
	try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
}
let schemeWatcher = false;

export function brand() {
	return current;
}

export function brandValue(key, fallback) {
	const v = current[key];
	return (v === undefined || v === null || v === '') ? (fallback === undefined ? '' : fallback) : v;
}

export function onBrandChange(fn) {
	if (typeof fn === 'function') listeners.push(fn);
}

function notify() {
	for (const fn of listeners) {
		try { fn(current); } catch (e) { /* a broken listener must not break the app */ }
	}
	window.dispatchEvent(new CustomEvent('brandChange', { detail: current }));
}

// Fetch the effective brand. Never throws: a node that is not upgraded yet, or
// a network hiccup, simply keeps the neutral defaults.
export async function loadBrand() {
	if (loaded) return current;
	loaded = true;

	// Build-time defaults (optional file).
	try {
		const res = await fetch('./brand.json', { cache: 'no-store' });
		if (res.ok) {
			const data = await res.json();
			if (data && typeof data === 'object') {
				current = Object.assign({}, NEUTRAL, sanitize(data));
			}
		}
	} catch (e) { /* no brand.json: fine */ }

	// Owner-configured values win, so renaming needs no redeploy.
	try {
		const res = await fetch('/api/brand', { cache: 'no-store' });
		if (res.ok) {
			const data = await res.json();
			if (data && data.ok && data.brand) {
				current = Object.assign({}, current, sanitize(data.brand));
			}
		}
	} catch (e) { /* offline or old node: keep what we have */ }

	applyBrandToDocument();
	notify();
	return current;
}

// Only accept plain strings of a sane length. This is operator-supplied data
// that ends up in the DOM, so it is validated here once.
const ALLOWED_KEYS = Object.keys(NEUTRAL);
const MAX_LEN = 400;

function sanitize(obj) {
	const out = {};
	for (const key of ALLOWED_KEYS) {
		const v = obj[key];
		if (typeof v !== 'string') continue;
		const trimmed = v.trim();
		if (!trimmed) continue;
		out[key] = trimmed.slice(0, MAX_LEN);
	}
	return out;
}

// Push the brand into the document: title, meta tags, footer, help text.
// Text is always assigned via textContent, never innerHTML.
export function applyBrandToDocument() {
	const name = brandValue('name', NEUTRAL.name);
	const tagline = brandValue('tagline', NEUTRAL.tagline);

	document.title = name;

	setMeta('name', 'description', tagline);
	setMeta('name', 'keywords', 'private chat, end-to-end encryption, nfc tag, tap to chat');
	setMeta('name', 'author', name);
	setMeta('property', 'og:title', name);
	setMeta('property', 'og:description', tagline);
	setMeta('property', 'og:type', 'website');
	// og:url deliberately points at this node, never at a vendor domain.
	setMeta('property', 'og:url', window.location.origin);
	setMeta('name', 'twitter:card', 'summary');
	setMeta('name', 'twitter:title', name);
	setMeta('name', 'twitter:description', tagline);

	// Footer: only rendered when the owner set one. An empty footer means the
	// page shows no attribution at all.
	const footer = document.querySelector('.powered-by');
	if (footer) {
		const text = brandValue('footer', '');
		footer.textContent = text;
		footer.style.display = text ? '' : 'none';
	}

	// Accent colour, if the owner chose one.
	const accent = brandValue('accentColor', '');
	if (accent && /^#[0-9a-fA-F]{3,8}$/.test(accent)) {
		// --brand-accent was written but never consumed anywhere, so the
		// colour picker did nothing. --color-accent is the token the actual
		// interface reads (focus rings, links, active states, flow buttons).
		const shown = prefersDark() ? accentForDark(accent) : accent;
		document.documentElement.style.setProperty('--brand-accent', accent);
		document.documentElement.style.setProperty('--color-accent', shown);
		document.documentElement.style.setProperty('--color-accent-hover', `color-mix(in srgb, ${shown} 86%, #000)`);
		document.documentElement.style.setProperty('--color-accent-soft', `color-mix(in srgb, ${shown} 14%, transparent)`);
		// Text on top of the accent (send button, own bubbles): black or white, whichever reads.
		document.documentElement.style.setProperty('--color-on-accent', readableOnAccent(shown));
		if (!schemeWatcher && window.matchMedia) {
			schemeWatcher = true;
			try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyBrandToDocument()); } catch (e) { /* older browsers */ }
		}
	}

	// Login heading.
	const loginTitle = document.getElementById('login-title');
	if (loginTitle && loginTitle.dataset.brandManaged === '1') {
		loginTitle.textContent = name;
	}

	// Help block: swap the vendor-specific copy for the neutral one.
	for (const el of document.querySelectorAll('[data-brand="aboutTitle"]')) {
		el.textContent = brandValue('aboutTitle', NEUTRAL.aboutTitle);
	}
	for (const el of document.querySelectorAll('[data-brand="aboutBody"]')) {
		el.textContent = brandValue('aboutBody', NEUTRAL.aboutBody);
	}

	renderLegalBar(document.getElementById('login-legal-bar'));
}

function setMeta(attr, key, content) {
	let el = document.querySelector(`meta[${attr}="${key}"]`);
	if (!el) {
		el = document.createElement('meta');
		el.setAttribute(attr, key);
		document.head.appendChild(el);
	}
	el.setAttribute('content', content);
}

// Replace {brand} placeholders in a translated string.
export function withBrand(text) {
	return String(text || '').replace(/\{brand\}/g, brandValue('name', NEUTRAL.name));
}

export function safeHttpUrl(raw) {
	const s = String(raw || '').trim();
	if (!s) return '';
	try {
		const u = new URL(s);
		return (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : '';
	} catch (e) {
		return '';
	}
}

export function safeEmail(raw) {
	const s = String(raw || '').trim();
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

export function openBuiltInLegalModal(kind) {
	const name = brandValue('name', NEUTRAL.name);
	const email = safeEmail(brandValue('contactEmail', ''));
	const contact = email || t('legal.contact_fallback', 'the in-app Report button');
	const isPrivacy = kind === 'privacy';
	const title = isPrivacy
		? t('legal.privacy_title', 'Privacy Notice')
		: t('legal.terms_title', 'Terms & Acceptable Use');
	const template = isPrivacy
		? t('legal.privacy_body', '{brand} processes only encrypted ciphertext, room hashes, and transient connection metadata for rate limiting. Room names and passwords stay in the URL fragment (#) and never reach the server. Opt-in abuse reports may include attached text. Contact: {contact}.')
		: t('legal.terms_body', '{brand} is independently operated by its node owner on their own infrastructure, not by the software template author. Messages are end-to-end encrypted. Do not use this service for illegal content, harassment, or spam. Contact: {contact}.');
	const body = template.replace(/\{brand\}/g, name).replace(/\{contact\}/g, contact);
	return showAlert(body, { title });
}

export function renderLegalBar(container) {
	if (!container) return;
	container.textContent = '';

	const termsUrl = safeHttpUrl(brandValue('termsUrl', ''));
	const privacyUrl = safeHttpUrl(brandValue('privacyUrl', ''));
	const email = safeEmail(brandValue('contactEmail', ''));

	const addSep = () => {
		const sep = document.createElement('span');
		sep.className = 'brand-legal-sep';
		sep.textContent = ' · ';
		container.appendChild(sep);
	};

	const makeItem = (label, href, onClick) => {
		if (href) {
			const a = document.createElement('a');
			a.href = href;
			a.target = '_blank';
			a.rel = 'noopener noreferrer';
			a.textContent = label;
			return a;
		}
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'brand-legal-btn';
		btn.textContent = label;
		btn.addEventListener('click', onClick);
		return btn;
	};

	container.appendChild(makeItem(t('legal.terms', 'Terms'), termsUrl, () => openBuiltInLegalModal('terms')));
	addSep();
	container.appendChild(makeItem(t('legal.privacy', 'Privacy'), privacyUrl, () => openBuiltInLegalModal('privacy')));
	if (email) {
		addSep();
		const mail = document.createElement('a');
		mail.href = 'mailto:' + email;
		mail.textContent = email;
		container.appendChild(mail);
	}
}

export const NEUTRAL_BRAND = NEUTRAL;
