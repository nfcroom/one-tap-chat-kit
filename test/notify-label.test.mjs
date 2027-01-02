// Alerts identify which sticker was used and follow the owner's UI language
// (4.3.19). Messages stay end-to-end encrypted, so an alert must carry the tag
// label (or a room hash fallback), never message plaintext.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ChatRoom } from '../worker/index.js';

function mk() {
	const map = new Map();
	const storage = {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { if ([].concat(k).length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + [].concat(k).length + ')'); for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) { const o = new Map(); for (const [k, v] of map) if (k.startsWith(prefix)) o.set(k, v); return o; },
		async getAlarm() { return null; }, async setAlarm() {}
	};
	return new ChatRoom({ storage, blockConcurrencyWhile: (f) => f() }, {});
}

const admin = (r, method, path, body) => r.handleAdmin(
	new Request('https://n.test' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
	new URL('https://n.test' + path), method, path);

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

console.log('\nTag labels and language in alerts');

await test('English alerts name the sticker without CJK quotes and never include message text', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.notifyUrl = 'https://discord.com/api/webhooks/1/abc';
		node.notifyLang = 'en';
		await r.state.storage.put('node', node);
		await r.state.storage.put('tag:tag301', { id: 'tag301', label: 'Luggage', enabled: true, version: 1, mode: 'daily' });

		await r.notifyMailbox('a1b2c3d4e5f6', 'tag301');
		assert.equal(calls.length, 1);
		const mail = JSON.parse(calls[0].body);
		assert.equal(mail.content, 'Luggage — Someone left a message');
		assert.equal(mail.title, 'New message — Luggage');
		assert.ok(!/secret note text/.test(JSON.stringify(mail)), 'no message plaintext in alert');

		r.lastNotifyAt['a1b2c3d4e5f6'] = 0;
		await r.notifyRoomEntry('a1b2c3d4e5f6', 'tag301');
		assert.equal(calls.length, 2);
		const tap = JSON.parse(calls[1].body);
		assert.equal(tap.content, 'Luggage — Someone tapped your NFC tag');
		assert.equal(tap.title, 'NFC tap — Luggage');
	} finally {
		globalThis.fetch = prev;
	}
});

await test('alerts follow the saved owner language (zh, de, fr, es), including the test notification', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const res = await admin(r, 'POST', '/api/admin/notify', {
			url: 'https://discord.com/api/webhooks/1/abc', lang: 'zh', test: true
		});
		const data = await res.json();
		assert.equal(data.notifyLang, 'zh');
		assert.equal(data.delivered, true);
		assert.match(calls[0].body, /测试通知/);
		const state = await (await admin(r, 'GET', '/api/admin/state')).json();
		assert.equal(state.notifyLang, 'zh');

		await r.state.storage.put('tag:tag301', { id: 'tag301', label: '行李箱', enabled: true, version: 1, mode: 'daily' });
		await r.notifyMailbox('a1b2c3d4e5f6', 'tag301');
		const zh = JSON.parse(calls[1].body);
		assert.equal(zh.content, '「行李箱」有人给你留了离线留言');
		assert.equal(zh.title, '新留言 — 行李箱');

		const node = await r.loadNode();
		node.notifyLang = 'de';
		await r.state.storage.put('node', node);
		r.lastNotifyAt['m:a1b2c3d4e5f6'] = 0;
		await r.notifyMailbox('a1b2c3d4e5f6', 'tag301');
		const de = JSON.parse(calls[2].body);
		assert.equal(de.content, '行李箱 — Jemand hat eine Nachricht hinterlassen');
		assert.equal(de.title, 'Neue Nachricht — 行李箱');
		for (const lang of ['fr', 'es']) {
			node.notifyLang = lang;
			await r.state.storage.put('node', node);
			r.lastNotifyAt['m:a1b2c3d4e5f6'] = 0;
			await r.notifyMailbox('a1b2c3d4e5f6');
			assert.ok(!/Someone left a message/.test(JSON.parse(calls[calls.length - 1].body).content), lang + ' must not fall back to English');
		}
	} finally {
		globalThis.fetch = prev;
	}
});

await test('ntfy.sh links still get plain text with a localized Title header', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		await admin(r, 'POST', '/api/admin/notify', { url: 'https://ntfy.sh/topic', lang: 'zh' });
		await r.state.storage.put('tag:tag301', { id: 'tag301', label: '行李箱', enabled: true });
		await r.notifyMailbox('a1b2c3d4e5f6', 'tag301');
		// 4.3.22: header values must be Latin-1, so the localized wording moved into the body.
		assert.equal(calls[0].headers.Title, 'NFC chat');
		assert.doesNotThrow(() => new Headers(calls[0].headers), 'a real Headers object accepts it');
		assert.equal(calls[0].body, '新留言 — 行李箱\n「行李箱」有人给你留了离线留言');
	} finally {
		globalThis.fetch = prev;
	}
});

await test('unnamed or unknown tags fall back to the room hash in the owner language', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.notifyUrl = 'https://discord.com/api/webhooks/1/abc';
		node.notifyLang = 'en';
		await r.state.storage.put('node', node);
		await r.state.storage.put('tag:oldtag1', { id: 'oldtag1', label: 'My tag', enabled: true, version: 1, mode: 'daily' });
		await r.notifyMailbox('a1b2c3d4e5f6', 'oldtag1');
		assert.equal(JSON.parse(calls[0].body).content, 'Someone left a message in room #a1b2c3d4');
		r.lastNotifyAt['m:a1b2c3d4e5f6'] = 0;
		await r.notifyMailbox('a1b2c3d4e5f6', 'unknown');
		assert.equal(JSON.parse(calls[1].body).content, 'Someone left a message in room #a1b2c3d4');
	} finally {
		globalThis.fetch = prev;
	}
});

await test('five languages explain tag naming, auto-numbering and that alerts never include message text', () => {
	const i18n = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	const vals = (k) => [...i18n.matchAll(new RegExp("'" + k + "':\\s*'(.*)'\\s*,?\\s*$", 'gm'))].map(m => m[1]);
	assert.equal(vals('admin.tag_name_label').length, 5);
	assert.equal(vals('admin.tag_name_note').length, 5);
	assert.equal(vals('admin.default_label_named').length, 5);
	for (const v of vals('admin.default_label_named')) assert.match(v, /\{n\}/);
	const chips = [
		'desk', 'room', 'table', 'luggage', 'keys', 'parking', 'pet', 'door'
	];
	for (const c of chips) {
		assert.equal(vals('admin.tag_chip_' + c).length, 5, 'admin.tag_chip_' + c);
	}
	const desc = vals('admin.notify_desc');
	assert.equal(desc.length, 5);
	for (const v of desc) assert.match(v, /(never the message text|不含留言内容|nunca el texto|jamais le texte|niemals den Nachrichtentext)/);
});

await test('client auto-numbers blank labels and sends its language when saving alerts', () => {
	const ad = readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
	assert.match(ad, /import \{ t, getCurrentLanguage \}/);
	assert.match(ad, /admin\.default_label_named.*replace\('\{n\}'/);
	assert.match(ad, /lang: notifyLang/);
	assert.match(ad, /admin\.tag_chip_luggage/);
	assert.match(ad, /admin\.tag_chip_door/);
	assert.equal((ad.match(/'admin\.tag_chip_[a-z]+'/g) || []).length, 8);
});

await test('ntfy publish semantics: plain text + Title for ntfy.sh, ntfy hosts and ?format=ntfy', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.notifyLang = 'zh';
		await r.state.storage.put('tag:tag301', { id: 'tag301', label: '行李箱', enabled: true, version: 1, mode: 'daily' });

		for (const url of [
			'https://ntfy.sh/topic',
			'https://ntfy.example.com/topic',
			'https://alerts.example.com/topic?format=ntfy',
			'https://discord.com/api/webhooks/1/abc'
		]) {
			node.notifyUrl = url;
			await r.state.storage.put('node', node);
			r.lastNotifyAt = {};
			await r.notifyMailbox('hash' + calls.length, 'tag301');
		}
		assert.equal(calls.length, 4);
		for (let i = 0; i < 3; i++) {
			assert.equal(calls[i].opts.headers['Content-Type'], 'text/plain; charset=utf-8', calls[i].url);
			assert.equal(calls[i].opts.body, '新留言 — 行李箱\n「行李箱」有人给你留了离线留言', calls[i].url);
			assert.equal(calls[i].opts.headers.Title, 'NFC chat', calls[i].url);
			assert.doesNotThrow(() => new Headers(calls[i].opts.headers), calls[i].url);
		}
		assert.match(calls[2].url, /format=ntfy/);
		const json = JSON.parse(calls[3].opts.body);
		assert.equal(json.content, '「行李箱」有人给你留了离线留言');
		assert.equal(json.title, '新留言 — 行李箱');
	} finally {
		globalThis.fetch = prev;
	}
	const zh = readFileSync(new URL('../MANUAL-ZH.md', import.meta.url), 'utf8');
	const en = readFileSync(new URL('../MANUAL-EN.md', import.meta.url), 'utf8');
	assert.match(zh, /format=ntfy/);
	assert.match(en, /format=ntfy/);
	assert.ok(!/自建 ntfy 读 `message`/.test(zh));
	assert.ok(!/self-hosted ntfy reads `message`/.test(en));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
