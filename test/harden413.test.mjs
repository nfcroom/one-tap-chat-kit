// 4.3.13: claim lock cannot lock the real owner out, per-address cap is configurable,
// and the small wording/UX fixes stay in place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ChatRoom } from '../worker/index.js';
import { perIpConnLimit, DEFAULT_CONN_PER_IP } from '../worker/config.js';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
function makeStorage() {
	const map = new Map();
	return {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { if ([].concat(k).length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + [].concat(k).length + ')'); for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) { const o = new Map(); for (const [k, v] of map) if (k.startsWith(prefix)) o.set(k, v); return o; },
		async getAlarm() { return null; }, async setAlarm() {}
	};
}
const TOKEN = 'Kq7Zp3Xv9Lm2Rt8Wb5Nc4Yd6AbCdEfGh';
function freshRoom() {
	return new ChatRoom({ storage: makeStorage(), blockConcurrencyWhile: (f) => f() }, { CLAIM_TOKEN: TOKEN });
}
let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
const status = async (res) => res.status;

console.log('\n4.3.13 hardening');

await test('wrong guesses from many addresses cannot lock out the real owner', async () => {
	const r = freshRoom();
	for (let i = 0; i < 60; i++) await r.handleClaim('wrong-' + i, '10.0.0.' + (i % 20));
	// the global failure budget (40) is now spent
	assert.equal(await status(await r.handleClaim('still-wrong', '10.9.9.9')), 429);
	const ok = await r.handleClaim(TOKEN, '203.0.113.7');
	assert.equal(ok.status, 200);
	const body = await ok.json();
	assert.equal(body.ok, true);
	assert.ok(body.ownerSecret && body.ownerSecret.length >= 20);
});

await test('the real token also works from an address that was itself throttled', async () => {
	const r = freshRoom();
	for (let i = 0; i < 10; i++) await r.handleClaim('nope' + i, '198.51.100.5');
	assert.equal(await status(await r.handleClaim('nope-again', '198.51.100.5')), 429);
	assert.equal(await status(await r.handleClaim(TOKEN, '198.51.100.5')), 200);
});

await test('a wrong token is still refused and a spent token stays spent', async () => {
	const r = freshRoom();
	assert.equal(await status(await r.handleClaim('x'.repeat(32), '192.0.2.1')), 403);
	assert.equal(await status(await r.handleClaim(TOKEN, '192.0.2.2')), 200);
	assert.notEqual(await status(await r.handleClaim(TOKEN, '192.0.2.3')), 200);
});

await test('per-address connection cap: default, override, clamping, junk', () => {
	assert.equal(DEFAULT_CONN_PER_IP, 60);
	assert.equal(perIpConnLimit({}), 60);
	assert.equal(perIpConnLimit(undefined), 60);
	assert.equal(perIpConnLimit({ MAX_CONN_PER_IP: '120' }), 120);
	assert.equal(perIpConnLimit({ MAX_CONN_PER_IP: '3' }), 10);
	assert.equal(perIpConnLimit({ MAX_CONN_PER_IP: '9999' }), 250);
	assert.equal(perIpConnLimit({ MAX_CONN_PER_IP: 'abc' }), 60);
	assert.equal(perIpConnLimit({ MAX_CONN_PER_IP: '-5' }), 60);
});

await test('the worker uses the configurable cap, not a fixed 60', () => {
	const src = read('worker/index.js').replace(/\/\/.*$/gm, '');
	assert.ok(!/MAX_CONN_PER_IP\s*=\s*60/.test(src));
	assert.match(src, /perIpConnLimit\(this\.env\)/);
	assert.match(read('wrangler.toml'), /MAX_CONN_PER_IP/);
});

await test('manual and site: owner link for the phone, time-zone note, unified Chinese wording', () => {
	const m = read('MANUAL-EN.md');
	assert.match(m, /claimed the node on a computer/i);
	assert.match(m, /daylight saving/i);
	const site = read('site/index.html');
	assert.ok(!/贴纸/.test(site), 'site still mixes 贴纸 and 标签');
	assert.match(site, /isPlainEmail|function safeEmail/);
	assert.match(read('deploy.cmd'), /owner link/i);
});

console.log(`\nharden413 tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
