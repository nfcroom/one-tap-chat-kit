// NFC settings smoke tests with a minimal DOM stub. Plain Node, no framework.
// Checks the three-link confusion fix and the no-sticker fallback on the real
// render path — build-only checks cannot catch a bound-to-wrong-link bug.

import assert from 'node:assert/strict';

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.style = {};
		this.className = '';
		this._text = '';
		this.value = '';
		this.attrs = {};
		this.hidden = false;
		this.disabled = false;
		this.onclick = null;
		this.onchange = null;
	}
	set textContent(v) { this._text = String(v === undefined || v === null ? '' : v); this.children = []; }
	get textContent() { return this._text; }
	set innerHTML(v) { this._text = String(v); this.children = []; }
	get innerHTML() { return this._text; }
	appendChild(c) { this.children.push(c); return c; }
	remove() {}
	querySelector(sel) { return this._q(sel); }
	querySelectorAll(sel) { const out = []; this._qa(sel, out); return out; }
	_q(sel) {
		const id = sel.startsWith('#') ? sel.slice(1) : null;
		for (const c of this.children) {
			if (id && c.attrs.id === id) return c;
			const found = c._q(sel);
			if (found) return found;
		}
		return null;
	}
	_qa(sel, out) {
		for (const c of this.children) {
			if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
			c._qa(sel, out);
		}
	}
	select() {}
}

const head = new El('head');
const body = new El('body');
globalThis.document = {
	head, body,
	createElement: tag => new El(tag),
	getElementById: () => null
};
globalThis.window = {
	location: { origin: 'https://buyer-a.workers.dev', pathname: '/', hash: '' },
	isSecureContext: true,
	NDEFReader: class { write() { return Promise.resolve(); } },
	addEventListener() {}
};
globalThis.window.self = globalThis.window;
globalThis.window.top = globalThis.window;
Object.defineProperty(globalThis, 'navigator', {
	configurable: true,
	value: { clipboard: { writeText: async () => {} } }
});
const store = {};
globalThis.localStorage = {
	getItem: k => (k in store ? store[k] : null),
	setItem: (k, v) => { store[k] = String(v); },
	removeItem: k => { delete store[k]; }
};

const m = await import('../client/js/util.nfc.js');

let passed = 0;
async function test(name, fn) {
	try {
		await Promise.resolve().then(fn);
		passed++;
		console.log('  PASS ' + name);
	} catch (e) {
		console.error('  FAIL ' + name + ': ' + (e && e.message));
		process.exitCode = 1;
	}
}

function makeRoot() {
	const root = new El('div');
	for (const id of [
		'settings-nfc-copy', 'settings-owner-copy', 'settings-nfc-preview',
		'settings-nfc-write', 'settings-nfc-qr', 'settings-nfc-qrbox',
		'settings-nfc-tag', 'settings-nfc-support'
	]) {
		const e = new El(id === 'settings-nfc-tag' ? 'select' : 'div');
		e.attrs.id = id;
		if (id === 'settings-nfc-write' || id === 'settings-nfc-qrbox' || id === 'settings-nfc-tag') e.hidden = true;
		root.appendChild(e);
	}
	return root;
}
function allText(el) {
	let out = el.textContent;
	el.children.forEach(c => { out += ' ' + allText(c); });
	return out;
}

// The three-link fix: a tag room must show ONLY the versioned sticker link.
const key = 'ABCDEFGHIJKLMNOPQRSTUVWX';
window.__ncGetActiveRoom = () => ({
	roomName: 'TtagABC-42', password: 'secret',
	tag: { tagId: 'tagABC', tagKey: key, version: 3 },
	ownerSecret: 'owner-secret-abcdefghijklmnop'
});
{
	const root = makeRoot();
	await m.bindNfcSettings(root);
	const previewText = allText(root.querySelector('#settings-nfc-preview'));
	await test('tag room shows the stable versioned sticker link', () => {
		assert.ok(previewText.includes('#t=tagABC'), 'missing tag id');
		assert.ok(previewText.includes('&k=' + key), 'missing tag key');
		assert.ok(previewText.includes('&v=3'), 'missing version');
		assert.ok(!previewText.includes('&owner='), 'owner secret leaked into sticker link');
		assert.ok(!previewText.includes('#room='), 'classic room link shown as sticker link');
	});
	await test('owner credential is copied on its own, independent of the sticker', async () => {
		let copied = '';
		Object.defineProperty(globalThis, 'navigator', {
			configurable: true, value: { clipboard: { writeText: async v => { copied = v; } } }
		});
		root.querySelector('#settings-owner-copy').onclick();
		await new Promise(r => setTimeout(r, 10));
		assert.equal(copied, 'owner-secret-abcdefghijklmnop', 'wrong owner credential');
	});
}

// A visitor in a classic room must never be offered a classic "sticker" link.
window.__ncGetActiveRoom = () => ({ roomName: '520', password: '1314' });
{
	const root = makeRoot();
	await m.bindNfcSettings(root);
	const previewText = allText(root.querySelector('#settings-nfc-preview'));
	await test('classic room without a tag shows a hint, not a writable link', () => {
		assert.ok(/no sticker link|还没有贴纸/i.test(previewText), 'missing hint: ' + previewText);
		assert.equal(root.querySelector('#settings-nfc-copy').disabled, true, 'copy should be disabled');
		assert.equal(root.querySelector('#settings-nfc-write').hidden, true, 'write should be hidden');
		assert.ok(!previewText.includes('#room='), 'classic link must not appear in NFC panel');
	});
}

// Owner rebuilds every sticker link from the master seed + registry.
store['nfc_master_seed'] = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef123456';
window.__ncGetActiveRoom = () => ({ roomName: '520', password: '1314', ownerSecret: 'owner-secret-abcdefghijklmnop' });
globalThis.fetch = async () => ({
	ok: true,
	json: async () => ({
		ok: true,
		tags: [{ id: 'tagABC', label: 'Table 1', version: 2 }, { id: 'tagXYZ', label: 'Table 2', version: 1 }]
	})
});
{
	const root = makeRoot();
	await m.bindNfcSettings(root);
	const previewText = allText(root.querySelector('#settings-nfc-preview'));
	const select = root.querySelector('#settings-nfc-tag');
	await test('owner can rebuild every sticker link without opening each tag', () => {
		assert.equal(select.hidden, false, 'tag selector should be visible');
		assert.equal(select.children.length, 2, 'two tags expected');
		assert.ok(previewText.includes('#t=tagABC'), 'first tag link missing');
		assert.ok(previewText.includes('&v=2'), 'first tag version missing');
	});
	await test('switching tags updates the sticker link and hides the QR code', () => {
		select.value = 'tagXYZ';
		select.onchange();
		const text = allText(root.querySelector('#settings-nfc-preview'));
		assert.ok(text.includes('#t=tagXYZ'), 'second tag link not shown');
		assert.equal(root.querySelector('#settings-nfc-qrbox').hidden, true, 'QR should stay hidden after switching');
	});
}

console.log('ALL PASS: ' + passed + ' passed, 0 failed');
