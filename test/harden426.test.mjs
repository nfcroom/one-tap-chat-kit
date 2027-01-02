// 4.3.26 — Webhook hardening (plan V1.5): the alert address the owner saves must be
// a public https address; an alert never follows a redirect and never waits long.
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
const save = async (r, url, extra = {}) => admin(r, 'POST', '/api/admin/notify', { url, ...extra });

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

console.log('\nv4.3.26 webhook hardening');

const REFUSED = [
	'http://ntfy.sh/topic', 'https://user:pw@ntfy.sh/topic',
	'https://localhost/x', 'https://app.localhost/x', 'https://127.0.0.1/x', 'https://127.8.8.8/x', 'https://0.0.0.0/x',
	'https://10.1.2.3/x', 'https://172.16.0.1/x', 'https://172.31.255.255/x', 'https://192.168.1.1/x', 'https://169.254.169.254/latest',
	'https://100.64.0.1/x', 'https://100.127.255.255/x', 'https://198.18.0.1/x', 'https://224.0.0.1/x', 'https://255.255.255.255/x', 'https://192.0.0.8/x',
	'https://2130706433/x', 'https://0x7f.1/x', 'https://017700000001/x', 'https://127.1/x',
	'https://[::1]/x', 'https://[::]/x', 'https://[fd00::1]/x', 'https://[fc00::5]/x', 'https://[fe80::1]/x', 'https://[ff02::1]/x',
	'https://[::ffff:127.0.0.1]/x', 'https://[::ffff:7f00:1]/x', 'https://[::ffff:10.0.0.1]/x', 'https://[::ffff:192.168.1.5]/x',
	'https://[64:ff9b::7f00:1]/x', 'https://[2002:7f00:1::1]/x', 'https://[2001:db8::1]/x',
	'https://printer.local/x', 'https://nas.internal/x', 'https://router.lan/x', 'https://x.home.arpa/x', 'https://intranet/x', 'https://nas/x', 'https://a.corp/x', 'https://host.localdomain/x',
	'https://localhost./x'
];
const ALLOWED = [
	'https://ntfy.sh/mytopic', 'https://api.day.app/KEY/title', 'https://discord.com/api/webhooks/1/x', 'https://hooks.slack.com/services/a/b/c',
	'https://ntfy.example.com:8443/t', 'https://my-ntfy.example.net/t?format=ntfy',
	'https://172.32.0.1/x', 'https://172.15.255.255/x', 'https://100.63.255.255/x', 'https://100.128.0.1/x', 'https://192.169.0.1/x', 'https://8.8.8.8/x', 'https://198.20.0.1/x',
	'https://[2606:4700:4700::1111]/x', 'https://[::ffff:8.8.8.8]/x', 'https://[2002:808:808::1]/x'
];

await test(`${REFUSED.length} private, internal, reserved or malformed addresses are refused when saved`, async () => {
	const r = mk();
	const wrongly = [];
	for (const u of REFUSED) {
		const res = await save(r, u);
		if (res.status !== 400) wrongly.push(u + ' -> ' + res.status);
	}
	assert.deepEqual(wrongly, []);
	assert.equal((await r.loadNode()).notifyUrl || '', '', 'nothing was stored');
});

await test(`${ALLOWED.length} ordinary public addresses are still accepted`, async () => {
	const r = mk();
	const wrongly = [];
	for (const u of ALLOWED) {
		const res = await save(r, u);
		if (res.status !== 200) wrongly.push(u + ' -> ' + res.status);
	}
	assert.deepEqual(wrongly, []);
});

await test('an empty address still clears the setting', async () => {
	const r = mk();
	await save(r, 'https://ntfy.sh/a');
	const res = await save(r, '');
	assert.equal(res.status, 200);
	assert.equal((await r.loadNode()).notifyUrl, '');
});

await test('an alert never follows a redirect and carries a 5 s abort signal', async () => {
	const prev = globalThis.fetch; const seen = [];
	globalThis.fetch = async (url, init) => { seen.push(init); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		await save(r, 'https://ntfy.sh/a');
		const res = await save(r, 'https://ntfy.sh/a', { test: true });
		assert.equal(res.status, 200);
		assert.equal(seen[0].redirect, 'error');
		assert.ok(seen[0].signal && typeof seen[0].signal.aborted === 'boolean' && seen[0].signal.aborted === false);
	} finally { globalThis.fetch = prev; }
});

await test('a redirect (the fetch rejects) is reported as a failed test, not a crash', async () => {
	const prev = globalThis.fetch;
	globalThis.fetch = async () => { throw new TypeError('redirect mode is set to error'); };
	try {
		const r = mk();
		await save(r, 'https://ntfy.sh/a');
		const res = await save(r, 'https://ntfy.sh/a', { test: true });
		assert.equal(res.status, 502);
		assert.equal((await res.json()).error, 'test_failed');
	} finally { globalThis.fetch = prev; }
});

await test('a hanging endpoint is cut off after about 5 s', async () => {
	const prev = globalThis.fetch;
	globalThis.fetch = (url, init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
	try {
		const r = mk();
		await save(r, 'https://ntfy.sh/a');
		const t0 = Date.now();
		const res = await save(r, 'https://ntfy.sh/a', { test: true });
		const took = Date.now() - t0;
		assert.equal(res.status, 502);
		assert.ok(took >= 4500 && took < 8000, 'took ' + took + ' ms');
	} finally { globalThis.fetch = prev; }
});

await test('an address saved by an older version that is now refused is not used for alerts', async () => {
	const prev = globalThis.fetch; let calls = 0;
	globalThis.fetch = async () => { calls++; return new Response('ok'); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.notifyUrl = 'https://100.64.0.5/hook';        // accepted before 4.3.26
		await r.state.storage.put('node', node);
		await r.notifyMailbox('chan-1', null);
		await tick(30);
		assert.equal(calls, 0, 'the old private address received nothing');
		node.notifyUrl = 'https://ntfy.sh/ok';
		await r.state.storage.put('node', node);
		await r.notifyMailbox('chan-2', null);
		await tick(30);
		assert.equal(calls, 1, 'a public address still gets its alert');
	} finally { globalThis.fetch = prev; }
});

await test('owner in an empty room is not told that messages "wait for the owner"; the line exists in five languages', () => {
	const room = readFileSync(new URL('../client/js/room.js', import.meta.url), 'utf8');
	assert.match(room, /if \(rd\.isOwner\) \{ roomNote\(rd, t\('system\.owner_alone'/);
	const i = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	assert.equal(i.split("'system.owner_alone'").length - 1, 5);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.26 webhook hardening');
