// 4.3.14: rotating tags need a real period, randomness fails closed, the flood guard
// counts real bytes, and the policy documents agree with each other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodeCrypto from 'node:crypto';
import { ChatRoom } from '../worker/index.js';
import { tagRoomName, currentDayIndex, isDayIndexValid } from '../worker/config.js';
import { sha256Hex, randomId } from '../worker/utils.js';
import { utf8Length, createLimiter, admit } from '../worker/limiter.js';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
function makeStorage() {
	const map = new Map();
	return {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) { const o = new Map(); for (const [k, v] of map) if (k.startsWith(prefix)) o.set(k, v); return o; },
		async getAlarm() { return null; }, async setAlarm() {}
	};
}
function room() {
	const r = new ChatRoom({ storage: makeStorage(), blockConcurrencyWhile: (f) => f() }, {});
	r.denied = [];
	r.denyJoin = (id, code, reason) => { r.denied.push([code, reason]); delete r.clients[id]; };
	return r;
}
const admin = (r, method, path, body) => r.handleAdmin(
	new Request('https://n.test' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
	new URL('https://n.test' + path), method, path);
let seq = 0;
async function join(r, tag, dayIndex, { omit = false } = {}) {
	const id = 'c' + (++seq);
	r.clients[id] = { connection: { send() {}, close() {} }, ip: '1.1.1.1', channel: null, shared: null };
	const msg = { a: 'j', p: sha256Hex(tagRoomName(tag.id, dayIndex, tag.version)), t: tag.id, v: tag.version };
	if (!omit) msg.i = dayIndex;
	r.denied.length = 0;
	try { await r.handleJoinChannel(id, msg); } catch (e) { /* later steps need a real socket */ }
	return r.denied.slice();
}
let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

console.log('\n4.3.14 hardening');

await test('isDayIndexValid: rotating tags need a real period, fixed tags need none', () => {
	const now = Date.now();
	const daily = { mode: 'daily', rotationHours: 24, validDays: 1, tzOffsetMinutes: 0, rotateHour: 0 };
	const cur = currentDayIndex(daily, now);
	assert.equal(isDayIndexValid(daily, cur, now), true);
	for (const bad of [null, undefined, NaN, 1.5, -3, '20000', {}, Infinity]) assert.equal(isDayIndexValid(daily, bad, now), false, String(bad));
	assert.equal(isDayIndexValid(daily, cur + 1, now), false, 'future');
	assert.equal(isDayIndexValid(daily, cur - 5, now), false, 'expired');
	const forever = { ...daily, validDays: 0 };
	for (const bad of [null, undefined, NaN, 1.5, -3]) assert.equal(isDayIndexValid(forever, bad, now), false, 'validDays 0: ' + String(bad));
	assert.equal(isDayIndexValid(forever, cur - 400, now), true, 'validDays 0 keeps old periods');
	const weekly = { mode: 'weekly', rotationHours: 168, validDays: 1, tzOffsetMinutes: 0, rotateHour: 0 };
	assert.equal(isDayIndexValid(weekly, null, now), false);
	assert.equal(isDayIndexValid({ mode: 'fixed' }, null, now), true);
	assert.equal(isDayIndexValid({ mode: 'fixed' }, undefined, now), true);
});

await test('joining a daily tag without a day is refused; the right day is not', async () => {
	const r = room();
	const data = await (await admin(r, 'POST', '/api/admin/tag', { id: 'daily00001', mode: 'daily', validDays: 1 })).json();
	assert.equal(data.ok, true);
	const tag = data.tag, cur = currentDayIndex(tag);
	assert.deepEqual(await join(r, tag, null, { omit: true }), [[4406, 'tag_expired']], 'no day at all');
	assert.deepEqual(await join(r, tag, cur - 9), [[4406, 'tag_expired']], 'an expired day');
	assert.deepEqual(await join(r, tag, 1.5), [[4406, 'tag_expired']], 'a fractional day');
	assert.deepEqual(await join(r, tag, cur), [], 'today is fine');
});

await test('validDays 0 still cannot mint arbitrary rooms from odd indexes', async () => {
	const r = room();
	const tag = (await (await admin(r, 'POST', '/api/admin/tag', { id: 'daily00002', mode: 'daily', validDays: 0 })).json()).tag;
	assert.deepEqual(await join(r, tag, -3), [[4406, 'tag_expired']]);
	assert.deepEqual(await join(r, tag, 2.25), [[4406, 'tag_expired']]);
	assert.deepEqual(await join(r, tag, null, { omit: true }), [[4406, 'tag_expired']]);
});

await test('a fixed tag still joins without a day', async () => {
	const r = room();
	const tag = (await (await admin(r, 'POST', '/api/admin/tag', { id: 'fixed00001', mode: 'fixed' })).json()).tag;
	assert.deepEqual(await join(r, tag, null, { omit: true }), []);
});

await test('randomId fails closed and no caller invents a fallback', () => {
	assert.match(randomId(4), /^[A-Za-z0-9_-]+$/);
	const orig = nodeCrypto.randomBytes;
	nodeCrypto.randomBytes = () => { throw new Error('no entropy'); };
	try { assert.throws(() => randomId(4), /secure_random_unavailable/); }
	finally { nodeCrypto.randomBytes = orig; }
	const src = read('worker/index.js').replace(/\/\/.*$/gm, '');
	assert.ok(!/randomId\([^)]*\)\s*\|\|/.test(src), 'randomId(...) || fallback');
});

await test('utf8Length equals the real UTF-8 size (ASCII, CJK, emoji, lone surrogates)', () => {
	const samples = ['', 'hello', 'héllo wörld', '你好，世界', '😀😀 ok 🧑‍💻', '\ud800', 'a\udc00b', '\ud83d', 'x'.repeat(5000) + '中'.repeat(5000)];
	for (const s of samples) assert.equal(utf8Length(s), Buffer.byteLength(s, 'utf8'), JSON.stringify(s).slice(0, 30));
	let seed = 7;
	const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
	for (let i = 0; i < 300; i++) {
		let s = '';
		for (let j = 0; j < 40; j++) s += String.fromCharCode(rnd() % 0xffff);
		assert.equal(utf8Length(s), Buffer.byteLength(s, 'utf8'));
	}
});

await test('the flood guard counts bytes, not characters', () => {
	const lim = createLimiter(0, { byteCapacity: 1000, byteRefillPerSec: 0 });
	const cjk = '中'.repeat(300);                  // 300 chars, 900 bytes
	assert.equal(admit(lim, utf8Length(cjk), 0), 'ok');
	assert.equal(admit(lim, utf8Length(cjk), 0), 'drop', 'the second 900-byte frame does not fit');
	assert.match(read('worker/index.js'), /admit\(this\.clients\[clientId\]\.limiter, utf8Length\(message\)/);
});

await test('policy documents agree about reports, address hashes and webhooks', () => {
	const aup = read('docs/ACCEPTABLE-USE.md'), pp = read('docs/PRIVACY-POLICY.md');
	assert.ok(!/It never contains message content, because the node\s+cannot read it/.test(aup), 'old absolute claim is back');
	assert.match(aup, /Let reporters attach the exact text/);
	assert.match(pp, /Let reporters attach the exact text/);
	assert.match(pp, /coarse hash(es)? of the network address/i);
	assert.match(pp, /Rate-limit counters/);
	assert.match(pp, /NOTIFY_WEBHOOK_URL/);
	assert.match(pp, /REPORT_WEBHOOK_URL/);
});

await test('the hero note on the dark hero is light; docs use one spelling; site tells visitors messages are live only', () => {
	const site = read('site/index.html');
	assert.ok(!/data-hero-note[^>]*var\(--ink-3\)/.test(site), 'hero note uses a dark-on-dark colour');
	assert.match(site, /data-hero-note[^>]*#cbd5e1/);
	for (const f of ['README.md', 'MANUAL-EN.md', 'docs/ACCEPTABLE-USE.md', 'docs/PRIVACY-POLICY.md', 'client/index.html'])
		assert.ok(!/\b(colour|licence|behaviour|unauthorised|organisation)\b/i.test(read(f)), f + ' has British spelling');
	assert.match(site, /live_only|not kept|no chat history|没有聊天记录/i);
});

await test('deploy.cmd opens the node for a zero-input claim; line endings stay CRLF', () => {
	const d = fs.readFileSync(new URL('../deploy.cmd', import.meta.url));
	const txt = d.toString('latin1');
	assert.match(txt, /first person to open a new node becomes its owner/i);
	assert.ok(!/--var\s+"CLAIM_TOKEN/.test(txt), 'deploy.cmd must not pass a claim token');
	assert.match(txt, /deployed-url\.txt/);
	assert.ok(!/claim-link\.txt|claim-token\.txt/.test(txt), 'no token files in the zero-input deployer');
	assert.equal((txt.match(/\r\n/g) || []).length, (txt.match(/\n/g) || []).length, 'deploy.cmd must stay CRLF');
});

console.log(`\nharden414 tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
