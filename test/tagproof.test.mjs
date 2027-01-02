// Tag key possession (4.3.12) against the real ChatRoom class and in-memory storage.
// Old tags (no proof) must keep working; new tags must refuse a joiner who only knows the id.
import assert from 'node:assert/strict';
import { ChatRoom } from '../worker/index.js';
import { tagRoomName } from '../worker/config.js';
import { sha256Hex } from '../worker/utils.js';
import { deriveTagProof, deriveTagKey } from '../client/js/util.tags.js';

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
function room() {
	const storage = makeStorage();
	const r = new ChatRoom({ storage, blockConcurrencyWhile: (f) => f() }, {});
	r.denied = [];
	r.denyJoin = (id, code, reason) => { r.denied.push([code, reason]); delete r.clients[id]; };
	return { r, storage };
}
const admin = (r, method, path, body) => r.handleAdmin(
	new Request('https://n.test' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
	new URL('https://n.test' + path), method, path);
let seq = 0;
async function join(r, { tagId, version = 1, proof, dayIndex = null, roomHash }) {
	const id = 'c' + (++seq);
	r.clients[id] = { connection: { send() {}, close() {} }, ip: '1.1.1.1', channel: null, shared: null };
	const hash = roomHash || sha256Hex(tagRoomName(tagId, dayIndex, version));
	const msg = { a: 'j', p: hash, t: tagId, v: version };
	if (dayIndex !== null) msg.i = dayIndex;
	if (proof !== undefined) msg.x = proof;
	// Round-trip through JSON so an omitted tag id is truly absent, as on the wire.
	const wire = JSON.parse(JSON.stringify(msg));
	r.denied.length = 0;
	try { await r.handleJoinChannel(id, wire); } catch (e) { /* later steps need a real socket */ }
	return { joined: !!(r.clients[id] && r.clients[id].channel), denied: r.denied.slice() };
}

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

const ID = 'tagproof01';
const KEY1 = await deriveTagKey('seed-for-tests', ID, 1);
const KEY2 = await deriveTagKey('seed-for-tests', ID, 2);
const P1 = await deriveTagProof(KEY1, ID, 1);
const P2 = await deriveTagProof(KEY2, ID, 2);

console.log('\nTag key possession');

await test('proofs are 43 chars, differ per key and per version, and are not the key', async () => {
	assert.match(P1, /^[A-Za-z0-9_-]{43}$/);
	assert.notEqual(P1, P2);
	assert.notEqual(P1, KEY1);
	assert.equal(await deriveTagProof(KEY1, ID, 1), P1, 'deterministic');
	assert.notEqual(await deriveTagProof(KEY1, 'otherid01', 1), P1, 'bound to the tag id');
});

await test('creating a tag with a proof stores only its hash and never returns it', async () => {
	const { r, storage } = room();
	const res = await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	const data = await res.json();
	assert.equal(data.ok, true);
	assert.equal(data.tag.proofSet, true);
	assert.equal('proofHash' in data.tag, false);
	assert.equal(storage.map.get('tag:' + ID).proofHash, sha256Hex(P1));
	assert.equal(JSON.stringify(storage.map.get('tag:' + ID)).includes(P1), false, 'the proof itself is not stored');
	const list = await (await admin(r, 'GET', '/api/admin/state')).json();
	assert.equal(list.tags[0].proofSet, true);
	assert.equal('proofHash' in list.tags[0], false);
});

await test('a joiner who only knows the tag id is refused', async () => {
	const { r } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	assert.deepEqual((await join(r, { tagId: ID })).denied, [[4403, 'tag_proof']]);
	assert.deepEqual((await join(r, { tagId: ID, proof: P2 })).denied, [[4403, 'tag_proof']], 'a proof for another version');
	assert.deepEqual((await join(r, { tagId: ID, proof: 'x'.repeat(43) })).denied, [[4403, 'tag_proof']]);
	assert.deepEqual((await join(r, { tagId: ID, proof: { evil: 1 } })).denied, [[4403, 'tag_proof']]);
});

await test('the holder of the key joins', async () => {
	const { r } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	const out = await join(r, { tagId: ID, proof: P1 });
	assert.deepEqual(out.denied, []);
	assert.equal(out.joined, true);
});

await test('omitting the tag id cannot bypass the proof (P0, 4.3.19)', async () => {
	const { r } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	// Knowing the derived room hash alone must not open the tag room.
	const hash = sha256Hex(tagRoomName(ID, null, 1));
	for (const extra of [{ roomHash: hash }, { roomHash: hash, proof: P1 }]) {
		assert.deepEqual((await join(r, extra)).denied, [[4403, 'tag_proof']], 'fixed: ' + JSON.stringify(extra));
	}
	const ok = await join(r, { tagId: ID, proof: P1 });
	assert.deepEqual(ok.denied, []);
});

await test('omitting t is also refused on a daily rotating tag, but ordinary rooms are unaffected', async () => {
	const { r, storage } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'daily', validDays: 1, version: 1, proof: P1 });
	const day = Math.floor(Date.now() / 86400000);
	assert.deepEqual((await join(r, { roomHash: sha256Hex(tagRoomName(ID, day, 1)) })).denied, [[4403, 'tag_proof']], 'daily without t');
	assert.deepEqual((await join(r, { tagId: ID, dayIndex: day, proof: P1 })).denied, [], 'daily with t and proof');
	// A classic room name is never a tag room: omitting t must still work there.
	await storage.put('meta:' + sha256Hex('FrontDesk'), { exists: true, closed: false });
	assert.deepEqual((await join(r, { roomHash: sha256Hex('FrontDesk') })).denied, [], 'ordinary room');
});

await test('a disabled tag rejects its room hash even when the room already exists (4.3.19 P2)', async () => {
	const { r, storage } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	// A legitimate visitor opens the room first, so meta.exists becomes true.
	assert.equal((await join(r, { tagId: ID, proof: P1 })).joined, true);
	const hash = sha256Hex(tagRoomName(ID, null, 1));
	assert.equal(storage.map.get('meta:' + hash).exists, true);
	await admin(r, 'PUT', '/api/admin/tag/' + ID, { enabled: false });
	assert.deepEqual((await join(r, { tagId: ID, proof: P1 })).denied, [[4405, 'tag_disabled']], 'with t');
	assert.deepEqual((await join(r, { roomHash: hash })).denied, [[4405, 'tag_disabled']], 'without t');
	// Re-enabling restores normal proof-checked access.
	await admin(r, 'PUT', '/api/admin/tag/' + ID, { enabled: true });
	assert.deepEqual((await join(r, { roomHash: hash })).denied, [[4403, 'tag_proof']]);
	assert.equal((await join(r, { tagId: ID, proof: P1 })).joined, true);
});

await test('the rh: index resolves used room hashes in O(1) and is cleaned on delete', async () => {
	const { r, storage } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'daily', validDays: 0, version: 1, proof: P1 });
	const day = Math.floor(Date.now() / 86400000);
	const today = sha256Hex(tagRoomName(ID, day, 1));
	assert.deepEqual(storage.map.get('rh:' + today), { t: ID }, 'current hash indexed at creation');
	const old = sha256Hex(tagRoomName(ID, day - 200, 1));
	storage.map.set('rh:' + old, { t: ID });
	assert.deepEqual((await join(r, { roomHash: old })).denied, [[4403, 'tag_proof']], 'indexed old hash is still protected');
	const res = await admin(r, 'DELETE', '/api/admin/tag/' + ID);
	assert.equal((await res.json()).ok, true);
	assert.equal(storage.map.has('rh:' + today), false, 'index cleaned on delete');
	assert.equal(storage.map.has('rh:' + old), false, 'old index cleaned on delete');
});

await test('tags created before 4.3.12 (no proof) still admit everyone who has the link', async () => {
	const { r, storage } = room();
	await storage.put('tag:' + ID, { id: ID, enabled: true, mode: 'fixed', version: 1, rotationHours: 0, validDays: 1 });
	for (const proof of [undefined, P1, 'whatever']) {
		const out = await join(r, { tagId: ID, proof });
		assert.deepEqual(out.denied, [], 'proof=' + proof);
		assert.equal(out.joined, true);
	}
});

await test('editing a tag keeps its proof; changing the version without a new proof drops it', async () => {
	const { r, storage } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	await admin(r, 'PUT', '/api/admin/tag/' + ID, { label: 'Front door', maxMembers: 5 });
	assert.equal(storage.map.get('tag:' + ID).proofHash, sha256Hex(P1));
	await admin(r, 'PUT', '/api/admin/tag/' + ID, { version: 2 });
	assert.equal('proofHash' in storage.map.get('tag:' + ID), false, 'a new key must not be held to the old proof');
});

await test('"Reset link" with the new proof switches to it; the old sticker is refused', async () => {
	const { r } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: P1 });
	const res = await (await admin(r, 'POST', '/api/admin/tag/' + ID + '/reset', { proof: P2 })).json();
	assert.equal(res.tag.version, 2);
	assert.equal(res.tag.proofSet, true);
	assert.equal((await join(r, { tagId: ID, version: 2, proof: P2 })).joined, true, 'the new link works');
	assert.deepEqual((await join(r, { tagId: ID, version: 1, proof: P1 })).denied, [[4412, 'tag_link_reset']]);
	assert.deepEqual((await join(r, { tagId: ID, version: 2, proof: P1 })).denied, [[4403, 'tag_proof']]);
});

await test('resetting an old tag with a new client adds the key check; an old client leaves it legacy', async () => {
	const a = room();
	await a.storage.put('tag:' + ID, { id: ID, enabled: true, mode: 'fixed', version: 1, rotationHours: 0, validDays: 1 });
	let res = await (await admin(a.r, 'POST', '/api/admin/tag/' + ID + '/reset', { proof: P2 })).json();
	assert.equal(res.tag.proofSet, true);
	const b = room();
	await b.storage.put('tag:' + ID, { id: ID, enabled: true, mode: 'fixed', version: 1, rotationHours: 0, validDays: 1 });
	res = await (await admin(b.r, 'POST', '/api/admin/tag/' + ID + '/reset', {})).json();
	assert.equal(res.tag.proofSet, false);
	assert.equal((await join(b.r, { tagId: ID, version: 2 })).joined, true);
});

await test('a malformed proof in an admin call is ignored rather than stored', async () => {
	const { r, storage } = room();
	await admin(r, 'POST', '/api/admin/tag', { id: ID, mode: 'fixed', version: 1, proof: 'short' });
	assert.equal('proofHash' in storage.map.get('tag:' + ID), false);
});

await test('the public tag endpoint whitelists fields (no proof hash)', async () => {
	const fs = await import('node:fs');
	const src = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
	const pub = src.slice(src.indexOf("const tagMatch = path.match"), src.indexOf('Public: encrypted table bottles'));
	assert.equal(/proofHash|\.\.\.tag|Object\.assign/.test(pub), false);
});

await test('client sends the link version and the proof when joining', async () => {
	const fs = await import('node:fs');
	const room = fs.readFileSync(new URL('../client/js/room.js', import.meta.url), 'utf8');
	assert.match(room, /version: tag \? tag\.version : 1/);
	assert.match(room, /tagProof: tag \? tag\.tagProof : ''/);
	assert.match(room, /deriveTagProof\(tagKey, tagId, version\)/);
	const nc = fs.readFileSync(new URL('../client/js/NodeCrypt.js', import.meta.url), 'utf8');
	assert.match(nc, /joinPacket\.x = this\.credentials\.tagProof/);
	assert.match(nc, /tagProof: extra\.tagProof/);
	const ad = fs.readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
	assert.match(ad, /proof: await deriveTagProof\(tagKey, tagId, version\)/);
	assert.match(ad, /deriveTagProof\(nextKey, tag\.id, nextVersion\)/);
});

console.log(`\ntagproof: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
