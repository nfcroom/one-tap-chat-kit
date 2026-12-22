// DOM regression test for unclaimed node claim modal visibility & accessibility.
import assert from 'node:assert/strict';

class ClassList {
	constructor(el) { this.el = el; this.set = new Set(); }
	add(...cls) { cls.forEach(c => this.set.add(c)); }
	remove(...cls) { cls.forEach(c => this.set.delete(c)); }
	contains(c) { return this.set.has(c); }
}

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.style = {};
		this.attrs = {};
		this.listeners = {};
		this.classList = new ClassList(this);
		this._className = '';
		this._text = '';
		this.value = '';
		this.id = '';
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
			const idx = this.parentNode.children.indexOf(this);
			if (idx >= 0) this.parentNode.children.splice(idx, 1);
		}
	}
	addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
	removeEventListener(ev, fn) {
		if (!this.listeners[ev]) return;
		this.listeners[ev] = this.listeners[ev].filter(f => f !== fn);
	}
	dispatch(ev, evtObj) { (this.listeners[ev] || []).forEach(fn => fn(evtObj)); }
	focus() { globalThis.document.activeElement = this; }
}

const head = new El('head');
const body = new El('body');
const docListeners = {};
const triggerBtn = new El('button');

globalThis.document = {
	head, body, activeElement: triggerBtn,
	createElement: (tag) => new El(tag),
	getElementById: (id) => {
		const walk = (n) => {
			if (n.id === id) return n;
			for (const c of n.children) { const r = walk(c); if (r) return r; }
			return null;
		};
		return walk(body);
	},
	addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
	removeEventListener: (ev, fn) => {
		if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter(f => f !== fn);
	}
};
globalThis.window = {
	location: { origin: 'https://test.workers.dev', pathname: '/', hash: '' },
	addEventListener() {}
};
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.fetch = async () => ({
	ok: true,
	json: async () => ({ claimed: false, claimMode: 'token' })
});
const store = {};
globalThis.localStorage = {
	getItem: k => (k in store ? store[k] : null),
	setItem: (k, v) => { store[k] = String(v); },
	removeItem: k => { delete store[k]; }
};

const { maybePromptClaim } = await import('../client/js/util.nfc.js');

await maybePromptClaim();
const overlay = document.getElementById('claim-panel');
assert.ok(overlay, 'claim-panel overlay must be mounted');
assert.equal(overlay.classList.contains('show'), true, 'overlay MUST have .show class so opacity is 1');
const dialog = overlay.children[0];
assert.equal(dialog.getAttribute('role'), 'dialog');
assert.equal(dialog.getAttribute('aria-modal'), 'true');

// Backdrop click closes overlay and restores focus
overlay.dispatch('click', { target: overlay });
assert.equal(document.getElementById('claim-panel'), null, 'backdrop click must close overlay');
assert.equal(document.activeElement, triggerBtn, 'focus must be restored on close');

// Re-open and test Escape
await maybePromptClaim();
assert.ok(document.getElementById('claim-panel'));
(docListeners['keydown'] || []).forEach(fn => fn({ key: 'Escape' }));
assert.equal(document.getElementById('claim-panel'), null, 'Escape must close overlay');

console.log('ALL PASS: claim-ui modal visibility, backdrop close, Escape & focus restore');
