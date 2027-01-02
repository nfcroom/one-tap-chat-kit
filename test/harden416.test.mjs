// 4.3.17: a node deployed with nothing typed is claimed by one explicit click, never
// silently; a reset node never falls back to "first visitor wins"; joining a room
// never claims; and the setup page keeps its text keys unique.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ChatRoom } from '../worker/index.js';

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
const mk = (env = {}) => new ChatRoom({ storage: makeStorage(), blockConcurrencyWhile: (f) => f() }, env);
const body = async (res) => ({ status: res.status, json: await res.clone().json() });
const TOKEN = 'Kq7Zp3Xv9Lm2Rt8Wb5Nc4Yd6';

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

console.log('\n4.3.17 claim rules');

await test('fresh node with no token is "auto"; of 10 simultaneous claims exactly one wins and later ones are refused', async () => {
	const r = mk();
	assert.equal(r.claimMode(), 'auto');
	const res = await Promise.all(Array.from({ length: 10 }, (_, i) => r.handleAutoClaim('ip' + i).then(body)));
	assert.equal(res.filter((x) => x.status === 200).length, 1);
	assert.equal(res.filter((x) => x.status === 409 && x.json.error === 'already_claimed').length, 9);
	const winner = res.find((x) => x.status === 200).json;
	assert.match(winner.ownerSecret, /^[A-Za-z0-9_-]{20,}$/);
	assert.equal((await body(await r.handleAutoClaim('late'))).status, 409);
});

await test('a successful claim is not recorded as a failed attempt', async () => {
	const r = mk();
	await r.handleAutoClaim('ipx');
	assert.deepEqual([...r.state.storage.map.keys()].filter((k) => k.startsWith('claimrl:')), []);
});

await test('joining a room never claims an "auto" node; only the explicit claim does', async () => {
	const r = mk();
	const joined = await r.resolveOwner('f'.repeat(64));
	assert.equal(joined.isOwner, false);
	assert.equal(joined.reason, 'claim_token_required');
	assert.equal((await r.loadNode()).ownerHash, null, 'node must stay unclaimed');
	assert.equal((await body(await r.handleAutoClaim('real'))).status, 200);
});

await test('RESET_OWNER on a node with no token is NOT first-visitor-wins: it needs a new CLAIM_TOKEN', async () => {
	const r = mk({ RESET_OWNER: 'a' });
	assert.equal(r.claimMode(), 'none');
	assert.equal((await body(await r.handleAutoClaim('s'))).status, 403);
	assert.equal((await body(await r.handleClaim('', 's'))).json.error, 'claim_token_required');
	assert.equal((await r.resolveOwner('e'.repeat(64))).reason, 'claim_token_required');
	r.env.CLAIM_TOKEN = TOKEN;
	assert.equal(r.claimMode(), 'token');
	assert.equal((await body(await r.handleClaim('wrong', 's'))).status, 403);
	assert.equal((await body(await r.handleClaim(TOKEN, 's'))).status, 200);
});

await test('resetting a node that was claimed with one click closes it again until a new token is set', async () => {
	const r = mk();
	assert.equal((await body(await r.handleAutoClaim('owner'))).status, 200);
	r.env.RESET_OWNER = 'b';
	await r.loadNode();
	assert.equal(r.claimMode(), 'none');
	assert.equal((await body(await r.handleAutoClaim('stranger'))).status, 403);
	assert.equal((await r.loadNode()).ownerHash, null);
});

await test('token mode is unchanged: right token claims once, a second use is refused', async () => {
	const r = mk({ CLAIM_TOKEN: TOKEN });
	assert.equal(r.claimMode(), 'token');
	assert.equal((await body(await r.handleClaim('wrong', 'a'))).status, 403);
	assert.equal((await body(await r.handleClaim(TOKEN, 'b'))).status, 200);
	const again = await body(await r.handleClaim(TOKEN, 'c'));
	assert.equal(again.status, 403);
	assert.equal(again.json.error, 'claim_token_used');
});

await test('ALLOW_UNCLAIMED=1 keeps its legacy meaning (first join claims) and POST without a token is refused', async () => {
	const r = mk({ ALLOW_UNCLAIMED: '1' });
	assert.equal(r.claimMode(), 'open');
	assert.equal((await body(await r.handleClaim('', 'a'))).status, 403);
	const j = await r.resolveOwner('d'.repeat(64));
	assert.equal(j.isOwner, true);
	assert.equal((await r.resolveOwner('c'.repeat(64))).isOwner, false);
});

console.log('\n4.3.17 client and setup page');

await test('the browser claims an "auto" node only inside the button handler, never on page load', () => {
	const src = read('client/js/util.nfc.js');
	assert.equal((src.match(/applyClaimToken\(null\)/g) || []).length, 1, 'exactly one silent-claim call site');
	assert.match(src, /button\.onclick = autoMode \? async \(\) => \{[\s\S]{0,120}applyClaimToken\(null\)/);
	assert.match(src, /if \(data\.claimMode === 'open'\) return;/);
});

await test('every language has the four "this is my node" strings', () => {
	const i18n = read('client/js/util.i18n.js');
	for (const k of ['claim.auto_title', 'claim.auto_desc', 'claim.auto_button', 'claim.auto_hint'])
		assert.equal((i18n.match(new RegExp("'" + k.replace('.', '\\.') + "'", 'g')) || []).length, 5, k);
});

await test('setup page: text keys are unique per language and every key used in the HTML exists in both languages', () => {
	const site = read('site/index.html');
	const start = site.indexOf('var I18N = {');
	const zh = site.indexOf('\n    zh: {', start);
	const en = site.indexOf('\n    en: {', start);
	assert.ok(start > 0 && en > 0 && zh > en, 'dictionary layout changed');
	const end = site.indexOf('\n  };', zh);
	const keysOf = (txt) => [...txt.matchAll(/^ {6}([A-Za-z0-9_]+):/gm)].map((m) => m[1]);
	const enKeys = keysOf(site.slice(en, zh));
	const zhKeys = keysOf(site.slice(zh, end));
	for (const [name, keys] of [['en', enKeys], ['zh', zhKeys]]) {
		const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
		assert.deepEqual(dup, [], name + ' has duplicate keys');
	}
	const used = [...site.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)].map((m) => m[1]);
	const missing = used.filter((k) => !enKeys.includes(k) || !zhKeys.includes(k));
	assert.deepEqual([...new Set(missing)], [], 'keys missing from a language');
	const liveOnly = used.filter((k) => k === 's4_li4');
	assert.equal(liveOnly.length, 1, 's4_li4 must be used once');
});

await test('no document or comment still says the address is random or secret enough to protect an unclaimed node', () => {
	for (const f of ['README.md', 'MANUAL-EN.md', 'site/index.html', 'wrangler.toml', '.dev.vars.example', 'worker/index.js', 'deploy.cmd'])
		assert.ok(!/random (workers\.dev )?address|随机地址|first person to open it becomes|first visitor to open a freshly/i.test(read(f)), f);
	const toml = read('wrangler.toml');
	assert.match(toml, /RESET_OWNER[\s\S]{0,200}NEW CLAIM_TOKEN/);
	assert.match(read('MANUAL-EN.md'), /Yes, this is my node/);
	assert.match(read('site/index.html'), /是的，这是我的节点/);
});

console.log(`\nharden416 tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
