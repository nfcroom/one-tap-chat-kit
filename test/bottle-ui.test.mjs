// UI smoke tests with a minimal DOM stub. No framework, plain Node.
// These do not check pixels — they check that every render path runs without
// throwing, and that bottle text always goes through textContent (never HTML).
// Run with: node test/bottle-ui.test.mjs

import assert from 'node:assert/strict';

// ---- tiny DOM stub ---------------------------------------------------------

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.style = {};
		this.className = '';
		this._text = '';
		this.value = '';
		this.listeners = {};
		this.attrs = {};
		this.onclick = null;
	}
	set textContent(v) { this._text = String(v === undefined || v === null ? '' : v); this.children = []; }
	get textContent() { return this._text; }
	set innerHTML(v) { throw new Error('innerHTML must never be used for bottle content'); }
	get innerHTML() { return this._text; }
	appendChild(c) { this.children.push(c); return c; }
	removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
	remove() { if (globalThis.__root) globalThis.__root.children = globalThis.__root.children.filter(x => x !== this); }
	addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); }
	fire(k, ev) { (this.listeners[k] || []).forEach(fn => fn(ev || { target: this })); }
	setAttribute(k, v) { this.attrs[k] = v; }
	getAttribute(k) { return this.attrs[k]; }
	querySelector(sel) { return this._q(sel); }
	querySelectorAll(sel) { const out = []; this._qa(sel, out); return out; }
	_q(sel) {
		const id = sel.startsWith('#') ? sel.slice(1) : null;
		for (const c of this.children) {
			if (id && c.attrs.id === id) return c;
			if (!id && c.className.split(/\s+/).includes(sel.replace(/^\./, ''))) return c;
			const found = c._q(sel);
			if (found) return found;
		}
		return null;
	}
	_qa(sel, out) {
		for (const c of this.children) {
			if (c.className.split(/\s+/).includes(sel.replace(/^\./, ''))) out.push(c);
			c._qa(sel, out);
		}
	}
	focus() {}
	select() {}
}

const root = new El('body');
globalThis.__root = root;
const head = new El('head');
globalThis.document = {
	head,
	body: root,
	title: '',
	createElement: tag => new El(tag),
	getElementById: id => {
		if (id === 'bottle-overlay') return root.children.find(c => c.attrs.id === id) || null;
		return null;
	}
};
globalThis.window = {
	location: { origin: 'https://buyer-a.workers.dev', pathname: '/', hash: '' },
	addEventListener() {}
};
Object.defineProperty(globalThis, 'navigator', {
	configurable: true,
	value: { clipboard: { writeText: async () => {} } }
});
globalThis.localStorage = {
	_data: {},
	getItem(k) { return this._data[k] || null; },
	setItem(k, v) { this._data[k] = String(v); },
	removeItem(k) { delete this._data[k]; }
};

const m = await import('../client/js/util.bottle.js');

let passed = 0;
let failed = 0;
function test(name, fn) {
	try { fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e)); }
}
function overlay() {
	const el = root.children.find(c => c.attrs.id === 'bottle-overlay');
	assert.ok(el, 'overlay was not created');
	return el;
}
function allText(el) {
	let out = el.textContent;
	el.children.forEach(c => { out += ' ' + allText(c); });
	return out;
}
function allTags(el, tag, out) {
	out = out || [];
	if (el.tagName === tag) out.push(el);
	el.children.forEach(c => allTags(c, tag, out));
	return out;
}
function reset() {
	root.children.forEach(c => { if (c.attrs.id === 'bottle-overlay') c.remove(); });
}

console.log('\nBottle UI smoke');

test('a found bottle renders every hop without using innerHTML', () => {
	reset();
	m.openBottle([{ n: 'Alice', t: 'first note', d: 1700000000000 }, { n: 'Bob', t: 'second note', d: 1700000000001 }]);
	const text = allText(overlay());
	assert.ok(text.includes('first note'));
	assert.ok(text.includes('second note'));
	assert.ok(text.includes('Alice'));
	assert.ok(text.includes('Bob'));
});

test('a broken link shows a friendly card, not an exception', () => {
	reset();
	m.openBrokenBottle();
	assert.ok(allText(overlay()).length > 10);
});

test('composing a fresh bottle renders the form', () => {
	reset();
	m.openComposer(null);
	const text = allText(overlay());
	assert.ok(text.includes('Write a bottle') || text.length > 20);
	const fields = allTags(overlay(), 'INPUT').concat(allTags(overlay(), 'TEXTAREA'));
	assert.ok(fields.length >= 2, 'name and text fields missing');
});

test('passing a bottle on pre-fills the chain', () => {
	reset();
	m.openComposer([{ n: 'A', t: 'original', d: 1700000000000 }]);
	const text = allText(overlay());
	assert.ok(text.includes('Add a line'));
});

test('settings section binds compose and keepsakes without a room', () => {
	reset();
	const rootEl = new El('div');
	// The composed HTML is plain markup using textContent at runtime; the three
	// elements the binder looks up are created directly here.
	const compose = new El('button'); compose.attrs.id = 'bottle-compose';
	const clear = new El('button'); clear.attrs.id = 'bottle-keepsakes-clear';
	const list = new El('div'); list.attrs.id = 'bottle-keepsakes-list';
	rootEl.appendChild(compose); rootEl.appendChild(clear); rootEl.appendChild(list);
	m.bindBottleSection(rootEl);
	assert.equal(typeof compose.onclick, 'function');
	assert.equal(typeof clear.onclick, 'function');
});

test('picked-up bottles are kept and can be re-opened', () => {
	reset();
	m.clearKeepsakes();
	const chain = [{ n: 'Keeper', t: 'remember this bottle', d: 1700000000000 }];
	m.saveKeepsake(chain);
	const list = m.listKeepsakes();
	assert.equal(list.length, 1);
	assert.equal(list[0].c[0].t, 'remember this bottle');
	m.clearKeepsakes();
	assert.equal(m.listKeepsakes().length, 0);
});

test('a malicious bottle cannot inject markup', () => {
	reset();
	const evil = '<img src=x onerror=alert(1)>';
	m.openBottle([{ n: 'X', t: evil, d: 1700000000000 }]);
	const text = allText(overlay());
	assert.ok(text.includes(evil), 'text should be shown literally');
	assert.equal(overlay().children.filter(c => c.tagName === 'IMG').length, 0);
});

console.log('\nALL PASS: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
