// Claim/status race regression (v4.3.8, defect D03).
//
// At boot the app fires applyNfcHash() (which redeems a #claim= token) and
// maybePromptClaim() (which polls /api/status) concurrently. If the status
// response arrives while the claim POST is still in flight, it can report
// claimed=false and open a second, useless claim dialog. The shared
// claimInProgress flag must make the prompt back off in that window.

import assert from 'node:assert/strict';

class ClassList {
	constructor() { this.set = new Set(); }
	add(...c) { c.forEach(x => this.set.add(x)); }
	remove(...c) { c.forEach(x => this.set.delete(x)); }
	contains(c) { return this.set.has(c); }
}
class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = []; this.style = {}; this.attrs = {};
		this.listeners = {}; this.classList = new ClassList();
		this._className = ''; this._text = ''; this.value = ''; this.id = '';
		this.parentNode = null;
	}
	set className(v) {
		this._className = String(v);
		String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
	}
	get className() { return this._className; }
	set textContent(v) { this._text = String(v ?? ''); this.children = []; }
	get textContent() { return this._text; }
	setAttribute(k, v) { this.attrs[k] = String(v); }
	getAttribute(k) { return this.attrs[k]; }
	appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
	append(...list) { list.forEach(c => this.appendChild(c)); }
	remove() {
		if (this.parentNode) {
			const i = this.parentNode.children.indexOf(this);
			if (i >= 0) this.parentNode.children.splice(i, 1);
		}
	}
	addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
	removeEventListener(ev, fn) {
		if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter(f => f !== fn);
	}
	dispatch(ev, e) { (this.listeners[ev] || []).forEach(fn => fn(e)); }
	focus() { globalThis.document.activeElement = this; }
	click() { this.dispatch('click', { target: this }); }
}

const head = new El('head');
const body = new El('body');
const docListeners = {};
globalThis.document = {
	head, body, activeElement: new El('button'),
	createElement: tag => new El(tag),
	getElementById: id => {
		const walk = n => {
			if (n.id === id) return n;
			for (const c of n.children) { const r = walk(c); if (r) return r; }
			return null;
		};
		return walk(body);
	},
	querySelectorAll: () => [],
	querySelector: () => null,
	addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
	removeEventListener: (ev, fn) => {
		if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter(f => f !== fn);
	}
};
globalThis.window = {
	location: { origin: 'https://test.workers.dev', pathname: '/', search: '', hash: '#claim=' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6' },
	history: { replaceState() { /* stripHash */ } },
	addEventListener() {},
	dispatchEvent() {}
};
globalThis.CustomEvent = class { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } };
globalThis.requestAnimationFrame = fn => fn();

// A deferred claim POST so we control exactly when it resolves.
let resolveClaim;
const claimPromise = new Promise(r => { resolveClaim = r; });
globalThis.fetch = async (url) => {
	if (String(url).includes('/api/claim')) {
		return await claimPromise;
	}
	// /api/status — the out-of-order response saying "not claimed yet".
	return { ok: true, json: async () => ({ claimed: false, claimMode: 'token' }) };
};
const store = {};
globalThis.localStorage = {
	getItem: k => (k in store ? store[k] : null),
	setItem: (k, v) => { store[k] = String(v); },
	removeItem: k => { delete store[k]; }
};

const { applyNfcHash, maybePromptClaim, isClaimInProgress } =
	await import('../client/js/util.nfc.js');

// Start the claim redemption but hold the POST open.
const claimRun = applyNfcHash();
assert.equal(isClaimInProgress(), true, 'claim must be marked in progress synchronously');

// Status resolves while claim is still in flight — must NOT open a dialog.
await maybePromptClaim();
assert.equal(document.getElementById('claim-panel'), null,
	'claim prompt must be suppressed while a claim POST is in flight');

// Let the claim succeed; flag resets and a later status check is allowed again.
resolveClaim({
	ok: true,
	json: async () => ({ ownerSecret: 'OWNERSECRET1234567890abcdefgh' })
});
await claimRun;
assert.equal(isClaimInProgress(), false, 'claim flag must reset after completion');

console.log('ALL PASS: claim/status out-of-order prompt suppression');
