// 4.3.32 — hardening after two more reviews of 4.3.31.
//  - every multi-key storage delete is cut into batches of at most 128 (and the test
//    stores now refuse more, like the platform documents)
//  - the cleanup alarm always sets the next alarm, gives each prefix its own allowance
//    and resume point, comes back soon when work is left and waits after a failure
//  - the page may connect to its own address only (no bare ws: / wss:)
//  - setup page validates what config.js holds; small accessibility / wording fixes
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const { ChatRoom } = await import('../worker/index.js');
const worker = (await import('../worker/index.js')).default;

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
const readRel = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const MIN = 60 * 1000, HOUR = 60 * MIN;

// A Durable Object store that behaves like the documented one: at most 128 keys per
// delete, list() honours prefix / limit / startAfter, and the alarm is recorded.
function mk() {
	const map = new Map();
	const calls = { deleteSizes: [], failList: new Set() };
	let alarm = null;
	const storage = {
		map, calls,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { const ks = [].concat(k); if (ks.length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + ks.length + ')');
			calls.deleteSizes.push(ks.length);
			for (const key of ks) map.delete(key);
		},
		async list({ prefix = '', limit = Infinity, startAfter = null } = {}) {
			if (calls.failList.has(prefix)) throw new Error('list failed: ' + prefix);
			const out = new Map();
			for (const k of [...map.keys()].filter((x) => x.startsWith(prefix)).sort()) {
				if (startAfter !== null && k <= startAfter) continue;
				out.set(k, map.get(k));
				if (out.size >= limit) break;
			}
			return out;
		},
		async getAlarm() { return alarm; }, async setAlarm(t) { alarm = t; },
		get alarmAt() { return alarm; }
	};
	const r = new ChatRoom({ storage, blockConcurrencyWhile: (f) => f() }, {});
	// A Durable Object alarm that is running is spent: unless the handler sets a new one,
	// there is none. (The constructor set one; clear it as the platform would when firing.)
	const run = r.alarm.bind(r);
	r.alarm = async () => { await new Promise((res) => setTimeout(res, 0)); alarm = null; return run(); };   // let the constructor's own ensureAlarm finish first
	return { r, storage };
}
const staleRl = (n, prefix = 'getrl:') => { const m = new Map(); for (let i = 0; i < n; i++) m.set(prefix + 'k' + String(i).padStart(5, '0'), { ts: 1 }); return m; };
const fill = (storage, m) => { for (const [k, v] of m) storage.map.set(k, v); };
const near = (at, ms) => Math.abs(at - Date.now() - ms) < 5000;

console.log('\nv4.3.32 batched deletes, cleanup alarm, CSP, setup page');

await test('D-1: 300 expired keys in one sweep are all removed, in batches of at most 128', async () => {
	const { r, storage } = mk(); fill(storage, staleRl(300));
	await r.alarm();
	assert.equal([...storage.map.keys()].filter((k) => k.startsWith('getrl:')).length, 0);
	assert.ok(storage.calls.deleteSizes.length >= 3 && Math.max(...storage.calls.deleteSizes) <= 128, storage.calls.deleteSizes.join(','));
});

await test('D-2: the only direct storage.delete in the Worker is inside deleteKeys; it drops duplicates and empty keys', () => {
	for (const f of readdirSync(new URL('../worker/', import.meta.url)).filter((x) => x.endsWith('.js'))) {
		const src = readRel('worker/' + f);
		const direct = [...src.matchAll(/\bstorage\.delete\(/g)].length;
		assert.equal(direct, f === 'index.js' ? 1 : 0, f + ' has ' + direct + ' direct storage.delete calls');
	}
	const src = readRel('worker/index.js');
	assert.match(src, /async function deleteKeys\(storage, keys\) \{[\s\S]{0,400}new Set\([\s\S]{0,200}k !== ''[\s\S]{0,200}i \+= 128/);
});

await test('D-3: every test store in the suite refuses a delete of more than 128 keys', () => {
	const bad = [];
	for (const f of readdirSync(new URL('../test/', import.meta.url)).filter((x) => x.endsWith('.test.mjs'))) {
		for (const line of readRel('test/' + f).split('\n')) if (/async delete\(k\)/.test(line) && !/128/.test(line)) bad.push(f);
	}
	assert.deepEqual(bad, []);
});

await test('D-4: the live keys of every kind are left alone; only expired ones go', async () => {
	const { r, storage } = mk(); const now = Date.now();
	storage.map.set('mb:h.x:live', { ts: now }); storage.map.set('mb:h.x:old', { ts: now - 8 * 24 * HOUR });
	storage.map.set('getrl:live', { ts: now }); storage.map.set('getrl:old', { ts: 1 });
	storage.map.set('report:live', { ts: now }); storage.map.set('report:old', { ts: now - 31 * 24 * HOUR });
	storage.map.set('ban:live', { until: now + HOUR }); storage.map.set('ban:old', { until: 5 });
	await r.alarm();
	const left = [...storage.map.keys()].filter((k) => !k.startsWith('alarm')).sort();
	assert.deepEqual(left, ['ban:live', 'getrl:live', 'mb:h.x:live', 'report:live']);
});

await test('D-5: the next alarm is set when the sweep succeeds (normal interval), and when it fails outright (normal interval, not shorter)', async () => {
	const a = mk(); await a.r.alarm();
	assert.ok(near(a.storage.alarmAt, 6 * HOUR), 'normal interval after a clean sweep');
	const b = mk(); b.r.sweepStorage = async () => { throw new Error('boom'); };
	await b.r.alarm();
	assert.ok(b.storage.alarmAt && near(b.storage.alarmAt, 6 * HOUR), 'still re-armed, at the long interval');
});

await test('D-6: work left over (a prefix hit its allowance) → next sweep in about 5 minutes, and it continues where it stopped', async () => {
	const { r, storage } = mk(); fill(storage, staleRl(1500));
	await r.alarm();
	const left1 = [...storage.map.keys()].filter((k) => k.startsWith('getrl:')).length;
	assert.equal(left1, 500, '1000 looked at and removed in the first sweep');
	assert.ok(near(storage.alarmAt, 5 * MIN), 'short interval because work is left');
	await r.alarm();
	assert.equal([...storage.map.keys()].filter((k) => k.startsWith('getrl:')).length, 0);
	assert.ok(near(storage.alarmAt, 6 * HOUR), 'back to the normal interval when nothing is left');
	assert.equal(storage.map.has('alarmcursor'), false, 'no resume point kept once a prefix is finished');
});

await test('D-7: a failure does NOT shorten the interval, even if another prefix still has work; the other prefixes are still cleaned', async () => {
	const { r, storage } = mk(); fill(storage, staleRl(1500));
	storage.map.set('mb:h.x:old', { ts: 1 });
	storage.calls.failList.add('bottle:');                 // one prefix cannot be listed
	await r.alarm();
	assert.equal(storage.map.has('mb:h.x:old'), false, 'a later prefix was still swept');
	assert.ok(near(storage.alarmAt, 6 * HOUR), 'long interval after a failure');
});

await test('D-8: one prefix with a huge backlog of LIVE keys cannot starve another: the others are swept in the same run, and the big one is reached over several runs', async () => {
	const { r, storage } = mk(); const now = Date.now();
	for (let i = 0; i < 2500; i++) storage.map.set('getrl:a' + String(i).padStart(5, '0'), { ts: now });        // live, sorted first
	for (let i = 0; i < 5; i++) storage.map.set('getrl:z' + i, { ts: 1 });                                          // stale, sorted last
	storage.map.set('mb:h.x:old', { ts: 1 });
	await r.alarm();
	assert.equal(storage.map.has('mb:h.x:old'), false, 'the mailbox prefix got its own allowance in the first run');
	assert.equal(storage.map.has('getrl:z0'), true, 'the stale keys behind the live ones are not reached yet');
	await r.alarm(); await r.alarm();
	assert.equal(storage.map.has('getrl:z0'), false, 'the resume point carried the sweep through to them');
});

await test('D-9: the resume point is kept in storage (it survives the object being evicted), and a junk one is ignored', async () => {
	const { r, storage } = mk(); const now = Date.now();
	for (let i = 0; i < 1200; i++) storage.map.set('getrl:a' + String(i).padStart(5, '0'), { ts: now });
	await r.alarm();
	assert.equal(typeof storage.map.get('alarmcursor')['getrl:'], 'string');
	storage.map.set('alarmcursor', { 'getrl:': 'mb:not-this-prefix', 'mb:': 42 });
	await r.alarm();                                         // must not throw or loop
	assert.ok(storage.alarmAt);
});

await test('D-10: the Worker answers every page with a CSP whose connect-src names this host only (no bare ws: / wss:)', async () => {
	const env = {
		ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
		CHAT_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('{}') }) }
	};
	for (const [url, socket] of [['https://node.example/', 'wss://node.example'], ['https://a.b.workers.dev/x/y', 'wss://a.b.workers.dev'], ['http://localhost:8787/', 'ws://localhost:8787'], ['https://n.example:8443/', 'wss://n.example:8443']]) {
		const res = await worker.fetch(new Request(url), env, {});
		const csp = res.headers.get('Content-Security-Policy');
		const connect = csp.match(/connect-src ([^;]*)/)[1];
		assert.equal(connect, "'self' " + socket, url);
		assert.doesNotMatch(connect, /(^|\s)wss?:(\s|$)/);
		assert.match(csp, /default-src 'self'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
	}
});

await test('D-11: the page carries no second, looser policy in a <meta> tag (client source and built page)', () => {
	for (const f of ['client/index.html', 'dist/index.html']) assert.doesNotMatch(readRel(f), /http-equiv="Content-Security-Policy"/i, f);
	assert.match(readRel('client/index.html'), /set by the Worker on every page response/);
});

await test('D-12: setup page: deployRepo must look like owner/repo, portableUrl must be https; anything else is treated as not configured', () => {
	const html = readRel('site/index.html');
	const fn = html.match(/function cleanRepo[\s\S]*?function fillRepo\(html\) \{[\s\S]*?\n  \}/)[0];
	const make = (repo) => new Function('cfg', fn + '; return { fillRepo, cleanHttps, cleanRepo };')({ deployRepo: repo });
	const sample = '<a href="{{repo}}/blob/main/M.md">x</a>';
	assert.equal(make('me/kit').fillRepo(sample), '<a href="https://github.com/me/kit/blob/main/M.md">x</a>');
	for (const bad of ['me/kit"><img src=x onerror=alert(1)>', 'https://evil.example/x', 'me/kit/extra', 'me kit', 'javascript:alert(1)//a/b', '/kit', 'me/']) {
		assert.equal(make(bad).cleanRepo(bad), '', bad);
		assert.equal(make(bad).fillRepo(sample), '<a href="#">x</a>', 'inert: ' + bad);
	}
	const h = make('').cleanHttps;
	assert.equal(h('https://example.com/a.zip'), 'https://example.com/a.zip');
	for (const bad of ['http://example.com/a.zip', 'javascript:alert(1)', '//example.com/a.zip', 'https://exa mple.com', 'https://x.com/"onclick=', '']) assert.equal(h(bad), '', bad);
});

await test('D-13: setup page: the brand link is relative; a switched-off portable button says why (both languages)', () => {
	const html = readRel('site/index.html');
	assert.match(html, /<a class="brand" href="\.\/">/);
	assert.match(html, /data-portable-note hidden role="status"/);
	assert.match(html, /portableUrl 设为便携部署包的 https 下载链接/);
	assert.match(html, /set portableUrl to the https download link/);
});

await test('D-14: the oversize-bytes warning colour follows the theme (light and dark) instead of a fixed brown', () => {
	const css = readRel('client/css/settings-modern.css');
	assert.match(css, /\.admin-link-bytes\.ui-warn \{ color: var\(--color-warn-ink, #9a5b00\); \}/);
	assert.doesNotMatch(css, /#b25e00/);
});

await test('D-15: the English manual is gender-neutral about the owner', () => {
	assert.doesNotMatch(readRel('MANUAL-EN.md'), /\b(when|while|if|until) he\b/i);
});

await test('D-16: deploy.cmd refuses a folder path containing "!" (checked while delayed expansion is still off) and turns colour off for wrangler', () => {
	const cmd = readFileSync(new URL('../deploy.cmd', import.meta.url), 'latin1');
	const first = cmd.indexOf('setlocal EnableExtensions DisableDelayedExpansion');
	const check = cmd.indexOf('if not "%HERE:!=%"=="%HERE%" (');
	const enable = cmd.indexOf('setlocal EnableExtensions EnableDelayedExpansion');
	assert.ok(first >= 0 && first < check && check < enable, 'order: expansion off → check → expansion on');
	assert.match(cmd, /set "HERE=%~dp0"/);
	assert.match(cmd, /exit \/b 1/);
	assert.ok(cmd.indexOf('set "NO_COLOR=1"') > enable && cmd.indexOf('set "NO_COLOR="') > cmd.indexOf('set "NO_COLOR=1"'));
	assert.equal((cmd.match(/\r\n/g) || []).length, (cmd.match(/\n/g) || []).length, 'CRLF kept');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.32 batched deletes, alarm, CSP, setup page');
