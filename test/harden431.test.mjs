// 4.3.31 — bug-fix release after two external reviews of 4.3.30.
//  - "Reset link" and "Turn off" end the live visitors of that tag (the owner stays); a late put is refused
//  - "Reset and delete old notes" covers every version not known to be expired, and says so honestly
//  - a tag at the version ceiling refuses Reset with 409 and changes nothing
//  - the reset route reads the request before the tag
//  - the history list is read in slices with a cursor; the client keeps asking
//  - editing a tag's rotation keeps the old setting so notes left under it stay reachable

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---- browser stubs (same approach as alone-behavior.test.mjs) ----------------
class El {
	constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.style = {}; this.className = ''; this._text = ''; this.attrs = {}; }
	set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
	get textContent() { return this._text; }
	set innerHTML(v) { this._text = String(v); this.children = []; }
	get innerHTML() { return this._text; }
	appendChild(c) { this.children.push(c); return c; }
	remove() {} querySelector() { return null; } querySelectorAll() { return []; } closest() { return null; }
	setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k] || null; }
	classList = { add() {}, remove() {}, contains() { return false; }, toggle() {} };
	addEventListener() {} removeEventListener() {}
}
globalThis.document = { head: new El('head'), body: new El('body'), createElement: t => new El(t), createTextNode: t => ({ nodeValue: t }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
globalThis.window = { location: { origin: 'https://buyer-a.workers.dev', pathname: '/', hash: '' }, isSecureContext: true, addEventListener() {}, removeEventListener() {} };
globalThis.window.self = globalThis.window; globalThis.window.top = globalThis.window;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => {} } } });
const lsStore = {};
globalThis.localStorage = { getItem: k => (k in lsStore ? lsStore[k] : null), setItem: (k, v) => { lsStore[k] = String(v); }, removeItem: k => { delete lsStore[k]; } };

const { ChatRoom } = await import('../worker/index.js');
const { encryptMessage, decryptMessage } = await import('../worker/utils.js');
const room = await import('../client/js/room.js');
const { sealMail } = await import('../client/js/util.roomkeys.js');
const { MAX_NAME } = await import('../client/js/util.profile.js');

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

// ---- Worker harness ----------------------------------------------------------
function mk(delay = 0) {
	const map = new Map();
	const slow = () => (delay ? tick(delay) : Promise.resolve());
	const storage = {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { await slow(); map.set(k, v); },
		async delete(k) { if ([].concat(k).length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + [].concat(k).length + ')'); await slow(); for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) { await slow(); const o = new Map(); for (const [k, v] of map) if (k.startsWith(prefix)) o.set(k, v); return o; },
		async getAlarm() { return null; }, async setAlarm() {}
	};
	return new ChatRoom({ storage, blockConcurrencyWhile: (f) => f() }, {});
}
const KEY = new Uint8Array(32).fill(7);
function addClient(r, id, { owner = false, channel = 'chan1', device = '' } = {}) {
	const sent = [];
	const c = { connection: { readyState: 1, send: (m) => sent.push(m) }, shared: KEY, channel, isOwner: owner, deviceId: device, tagId: null };
	r.clients[id] = c;
	(r.channels[channel] = r.channels[channel] || []).push(id);
	return { c, sent, msgs: () => sent.map((w) => decryptMessage(w, KEY)) };
}
const note = (r, channel, id, extra = {}) => r.state.storage.put('mb:' + channel + ':' + id, { id, d: '', m: 'ct-' + id, ts: Date.now(), ...extra });
const ID = (n) => String(n).padStart(14, '0') + '-0000000' + (n % 10);
const mailKeys = (r) => [...r.state.storage.map.keys()].filter((k) => k.startsWith('mb:'));

async function makeRoom() {
	room.roomsData.length = 0;
	const rd = room.getNewRoomData();
	rd.roomName = 'Door'; rd.myUserName = 'Visitor'; rd.aloneHinted = true; rd.mailAllowed = true;
	rd.mailKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
	rd.sent = []; rd.deleted = [];
	rd.chat = { putMailbox: (blob, id) => { rd.sent.push({ blob, id }); return true; }, deleteMailbox: (ids, id) => { rd.deleted.push({ ids, id }); return true; } };
	room.roomsData.push(rd);
	return rd;
}
const { tagRoomName, currentDayIndex } = await import('../worker/config.js');
const { sha256Hex } = await import('../worker/utils.js');


console.log('\nv4.3.31 revoke live visitors, purge everything, history slices, rotation edits');

const DAY = 24 * 3600 * 1000;
const T = (over = {}) => ({ id: 'RSET0001', mode: 'fixed', rotationHours: 0, tzOffsetMinutes: 0, rotateHour: 0, validDays: 0, enabled: true, version: 1, ...over });
const rotating = (over = {}) => T({ mode: 'daily', rotationHours: 24, validDays: 1, ...over });
async function put(r, tag) { await r.state.storage.put('tag:' + tag.id, tag); return tag; }
const hashOf = (tag, day, ver) => sha256Hex(tagRoomName(tag.id, day, ver));
const putNote = (r, tag, day, ver, id, extra = {}) => r.state.storage.put('mb:' + hashOf(tag, day, ver) + '.' + 'a'.repeat(64) + ':' + id, { id, d: '', m: 'ct-' + id, ts: Date.now(), ...extra });
function ownerOf(r, tag, id = 'o1') { const h = addClient(r, id, { owner: true, channel: 'cur.' + id }); h.c.tagId = tag.id; h.c.tagVersion = Number(tag.version) || 1; return h; }
const lastH = (h) => h.msgs().filter((m) => m.a === 'h').at(-1);
const lastQ = (h) => h.msgs().filter((m) => m.a === 'q').at(-1);
function adminCall(r, method, path, body) {
	const url = new URL('https://node.example' + path);
	const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
	return r.handleAdmin(request, url, method, path);
}
const adminReset = (r, id, body) => adminCall(r, 'POST', '/api/admin/tag/' + id + '/reset', body);
const adminPut = (r, id, body) => adminCall(r, 'PUT', '/api/admin/tag/' + id, body);
// A visitor connection of a tag, with a close() we can watch.
function visitor(r, id, tag, { version, channel = 'room.' + tag.id } = {}) {
	const h = addClient(r, id, { owner: false, channel });
	h.c.tagId = tag.id; h.c.tagVersion = version === undefined ? (Number(tag.version) || 1) : version; h.c.policy = 'doorbell';
	h.closed = [];
	h.c.connection.close = (code, reason) => { h.closed.push([code, reason]); h.c.connection.readyState = 3; };
	return h;
}
const mailCount = (r) => mailKeys(r).length;

await test('W-1: Reset link ends the live visitors of the old version, keeps the owner and visitors of the new version', async () => {
	const r = mk(); const tag = await put(r, T());
	const v1 = visitor(r, 'v1', tag); const v2 = visitor(r, 'v2', tag);
	const o = ownerOf(r, tag);
	const res = await adminReset(r, tag.id, {});
	assert.equal(res.status, 200);
	assert.deepEqual(v1.closed, [[4412, 'tag_link_reset']]);
	assert.deepEqual(v2.closed, [[4412, 'tag_link_reset']]);
	assert.equal(r.clients.v1, undefined); assert.equal(r.clients.v2, undefined);
	assert.ok(r.clients.o1, 'the owner stays connected');
	// A visitor who joined under the NEW version before the route finished is not touched.
	const r2 = mk(); const t2 = await put(r2, T({ id: 'RSET0002' }));
	const fresh = visitor(r2, 'f1', t2, { version: 2 }); const stale = visitor(r2, 's1', t2, { version: 1 });
	await adminReset(r2, t2.id, {});
	assert.deepEqual(fresh.closed, [], 'a connection already on the new version stays');
	assert.equal(stale.closed.length, 1);
});

await test('W-2: a visitor of another tag, or in the same room as the owner of another tag, is not touched', async () => {
	const r = mk(); const a = await put(r, T()); const b = await put(r, T({ id: 'RSET0002' }));
	const va = visitor(r, 'va', a); const vb = visitor(r, 'vb', b);
	await adminReset(r, a.id, {});
	assert.equal(va.closed.length, 1); assert.deepEqual(vb.closed, []);
	assert.ok(r.clients.vb);
});

await test('W-3: after the reset, the remaining members of the channel are told (member list) and an emptied channel is forgotten', async () => {
	const r = mk(); const tag = await put(r, T());
	const v1 = visitor(r, 'v1', tag, { channel: 'chanA' });
	const o = addClient(r, 'o1', { owner: true, channel: 'chanA' }); o.c.tagId = tag.id; o.c.tagVersion = 1;
	const lone = visitor(r, 'v9', tag, { channel: 'chanB' });
	await adminReset(r, tag.id, {});
	await tick(30);
	assert.deepEqual(r.channels.chanA, ['o1']);
	assert.equal(r.channels.chanB, undefined);
	assert.ok(o.msgs().some((m) => m.a === 'l'), 'the owner got a fresh member list');
});

await test('W-4: BACKSTOP — a connection that outlived its link (joined under v1, tag is v2) cannot leave a note; a current one can', async () => {
	const r = mk(); const tag = await put(r, T({ version: 2 }));
	const old = visitor(r, 'v1', tag, { version: 1 });
	await r.handleMailboxPut('v1', { a: 'p', m: 'late', i: 'r1' });
	assert.equal(lastQ(old).ok, false); assert.equal(lastQ(old).e, 'closed');
	assert.equal(mailCount(r), 0, 'nothing was stored in the old room');
	const cur = visitor(r, 'v2', tag, { version: 2, channel: 'room.cur' });
	await r.handleMailboxPut('v2', { a: 'p', m: 'ok', i: 'r2' });
	assert.equal(lastQ(cur).ok, true, 'control: the same route accepts a current visitor');
	assert.equal(mailCount(r), 1);
});

await test('W-5: Turn off ends live visitors (4405) and keeps the owner; a late put is refused; a deleted tag refuses too', async () => {
	const r = mk(); const tag = await put(r, T());
	const v = visitor(r, 'v1', tag); const o = ownerOf(r, tag);
	const res = await adminPut(r, tag.id, { enabled: false });
	assert.equal(res.status, 200);
	assert.deepEqual(v.closed, [[4405, 'tag_disabled']]);
	assert.ok(r.clients.o1);
	const late = visitor(r, 'v2', tag, { channel: 'room.x' });
	await r.handleMailboxPut('v2', { a: 'p', m: 'late', i: 'r3' });
	assert.equal(lastQ(late).e, 'closed'); assert.equal(mailCount(r), 0);
	await adminCall(r, 'DELETE', '/api/admin/tag/' + tag.id);
	const gone = visitor(r, 'v3', tag, { channel: 'room.y' });
	await r.handleMailboxPut('v3', { a: 'p', m: 'x', i: 'r4' });
	assert.equal(lastQ(gone).e, 'closed');
});

await test('W-6: other edits of an enabled tag, and turning a tag ON, close nobody', async () => {
	const r = mk(); const tag = await put(r, T());
	const v = visitor(r, 'v1', tag);
	await adminPut(r, tag.id, { label: 'Front door' });
	assert.deepEqual(v.closed, []);
	await adminPut(r, tag.id, { enabled: false });
	const w = visitor(r, 'v2', tag, { channel: 'room.z' });
	await adminPut(r, tag.id, { enabled: true });
	assert.deepEqual(w.closed, []);
});

await test('W-7: purge covers EVERY version not known to be expired, not only ten', async () => {
	const r = mk(); const tag = await put(r, T({ version: 30 }));
	for (const v of [1, 5, 12, 19, 29, 30]) await putNote(r, tag, null, v, 'v' + v);
	const res = await adminReset(r, tag.id, { purge: true });
	const body = await res.json();
	assert.equal(body.purged, true);
	assert.deepEqual(mailKeys(r), [], 'every older version, including v1, is empty');
});

await test('W-8: versions the records show as long expired are not probed (and neither is anything below them)', async () => {
	const r = mk(); const old = Date.now() - 10 * DAY;
	const retired = []; for (let v = 880; v < 900; v++) retired.push({ v, at: old });
	const tag = await put(r, T({ version: 900, retired }));
	let lists = 0; const orig = r.state.storage.list.bind(r.state.storage);
	r.state.storage.list = async (o) => { lists++; return orig(o); };
	const res = await adminReset(r, tag.id, { purge: true });
	assert.equal((await res.json()).purged, true);
	assert.ok(lists < 20, 'about ' + lists + ' storage listings, not hundreds');
});

await test('W-9: when the bound is hit the purge says so (purged:false) and still cleans what it reached', async () => {
	const r = mk(); const tag = await put(r, T({ version: 900 }));   // 899 older versions, no records
	await putNote(r, tag, null, 899, 'near'); await putNote(r, tag, null, 10, 'far');
	const res = await adminReset(r, tag.id, { purge: true });
	assert.equal((await res.json()).purged, false);
	const left = mailKeys(r).map((k) => k.split(':').pop());
	assert.deepEqual(left, ['far'], 'the nearest 200 versions were cleaned; the rest is reported, not claimed');
});

await test('W-10: a tag at the version ceiling refuses Reset with 409 version_limit and changes nothing (proof, version, retired)', async () => {
	const r = mk(); const proof = { alg: 'x', pub: 'P'.repeat(43) };
	const tag = await put(r, T({ version: 1000, retired: [{ v: 999, at: 1 }], proof }));
	const before = JSON.stringify(await r.loadTag(tag.id));
	const res = await adminReset(r, tag.id, { proof: { alg: 'x', pub: 'Q'.repeat(43) }, purge: true });
	assert.equal(res.status, 409);
	assert.equal((await res.json()).error, 'version_limit');
	assert.equal(JSON.stringify(await r.loadTag(tag.id)), before);
	const v1 = visitor(r, 'v1', tag, { version: 1000 });
	await adminReset(r, tag.id, {});
	assert.deepEqual(v1.closed, [], 'a refused reset disconnects nobody');
});

await test('W-11: the reset route reads the request body BEFORE it loads the tag', async () => {
	const r = mk(); const tag = await put(r, T());
	const events = [];
	const orig = r.loadTag.bind(r);
	r.loadTag = (id) => { events.push('load'); return orig(id); };
	const bytes = new TextEncoder().encode('{}');
	const body = new ReadableStream({ pull(c) { events.push('body'); c.enqueue(bytes); c.close(); } });
	const url = new URL('https://node.example/api/admin/tag/' + tag.id + '/reset');
	const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' });
	await r.handleAdmin(request, url, 'POST', url.pathname);
	assert.ok(events.indexOf('body') >= 0 && events.indexOf('body') < events.indexOf('load'), events.join(','));
});

await test('W-12: history is read in slices: following "next" visits every room once, and nothing is reported as cut', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0004', rotationHours: 1, version: 11 }));
	const d = currentDayIndex(tag, Date.now());
	await putNote(r, tag, d - 30, 1, 'a'); await putNote(r, tag, d - 1, 10, 'b'); await putNote(r, tag, d - 59, 5, 'c');
	const o = ownerOf(r, tag);
	const seen = new Set(); let cursor = 0, rounds = 0, last;
	for (;;) {
		o.c.lastHistoryAt = 0;
		await r.handleMailboxHistory('o1', { a: 'h', i: 'h' + rounds, ...(cursor ? { c: cursor } : {}) });
		last = lastH(o); rounds++;
		for (const g of last.p) for (const n of g.n) seen.add(n.i);
		if (last.next === null || last.next === undefined) break;
		cursor = last.next; assert.ok(rounds < 40);
	}
	assert.deepEqual([...seen].sort(), ['a', 'b', 'c']);
	assert.ok(rounds > 1, 'it took several slices');
	assert.equal(last.more, false); assert.ok(!last.w);
});

await test('W-13: the reason is told apart: too many notes → "items" (no cursor); rooms left out by a bound → "periods"', async () => {
	const r = mk(); const tag = await put(r, T());
	for (let i = 0; i < 120; i++) await putNote(r, tag, null, 1, String(i).padStart(14, '0') + '-0000000a');
	const r1 = mk(); const t1 = await put(r1, T({ version: 2, retired: [{ v: 1, at: Date.now() }] }));
	for (let i = 0; i < 120; i++) await putNote(r1, t1, null, 1, String(i).padStart(14, '0') + '-0000000a');
	const o = ownerOf(r1, t1);
	await r1.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.equal(lastH(o).w, 'items'); assert.equal(lastH(o).more, true); assert.equal(lastH(o).next, null);
	const r2 = mk(); const t2 = await put(r2, T({ version: 900 }));      // 200-version bound
	const o2 = ownerOf(r2, t2);
	await r2.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.equal(lastH(o2).w, 'periods'); assert.equal(lastH(o2).more, true);
});

await test('W-14: a cursor past the end, or a junk one, is harmless', async () => {
	const r = mk(); const tag = await put(r, T({ version: 2, retired: [{ v: 1, at: Date.now() }] }));
	const o = ownerOf(r, tag);
	for (const c of [99999, -5, 'x', 1.5, null]) {
		o.c.lastHistoryAt = 0;
		await r.handleMailboxHistory('o1', { a: 'h', i: 'h', c });
		assert.equal(lastH(o).ok, true);
	}
});

await test('W-15: editing the rotation keeps the old setting: a note left under the old rooms is still listed, deletable and purgeable', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0005' }));
	const d = currentDayIndex(tag, Date.now());
	await putNote(r, tag, d, 1, 'today'); await putNote(r, tag, d - 2, 1, 'two');
	assert.equal((await adminPut(r, tag.id, { rotationHours: 12 })).status, 200);
	const after = await r.loadTag(tag.id);
	assert.equal(after.version, 1, 'the version did not change');
	assert.equal(after.rotations.length, 1); assert.equal(after.rotations[0].rotationHours, 24);
	const o = ownerOf(r, after);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	const got = lastH(o).p.flatMap((g) => g.n.map((n) => n.i)).sort();
	assert.deepEqual(got, ['today', 'two']);
	// delete one of them through the same owner-only route
	await r.handleMailboxDelete('o1', { a: 'k', p: ['two'.padEnd(0) || 'x'], i: 'k0' });   // invalid id: ignored
	assert.equal(mailCount(r), 2);
});

await test('W-16: …and delete + purge reach them too (valid ids)', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0005' }));
	const d = currentDayIndex(tag, Date.now());
	await putNote(r, tag, d - 2, 1, ID(1)); await putNote(r, tag, d - 3, 1, ID(2));
	await adminPut(r, tag.id, { rotationHours: 12 });
	const o = ownerOf(r, await r.loadTag(tag.id));
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(1)], d: d - 2, i: 'k1' });
	assert.equal(lastQ(o).ok, true);
	assert.equal(mailCount(r), 1, 'the first one is gone');
	const res = await adminReset(r, tag.id, { purge: true });
	assert.equal((await res.json()).purged, true);
	assert.equal(mailCount(r), 0, 'the purge reached the note under the old 24-hour rooms');
});

await test('W-17: fixed→rotating and rotating→fixed edits keep the old rooms reachable; an edit that changes nothing records nothing', async () => {
	const r = mk(); const f = await put(r, T({ id: 'RSET0006' }));
	await putNote(r, f, null, 1, 'was-fixed');
	await adminPut(r, f.id, { mode: 'daily', rotationHours: 24 });
	const o = ownerOf(r, await r.loadTag(f.id));
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.deepEqual(lastH(o).p.flatMap((g) => g.n.map((n) => n.i)), ['was-fixed']);
	const r2 = mk(); const t = await put(r2, rotating({ id: 'RSET0007' }));
	const d = currentDayIndex(t, Date.now());
	await putNote(r2, t, d - 1, 1, 'was-rotating');
	await adminPut(r2, t.id, { mode: 'fixed' });
	const o2 = ownerOf(r2, await r2.loadTag(t.id));
	await r2.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.deepEqual(lastH(o2).p.flatMap((g) => g.n.map((n) => n.i)), ['was-rotating']);
	const r3 = mk(); const q = await put(r3, rotating({ id: 'RSET0008' }));
	await adminPut(r3, q.id, { label: 'x' }); await adminPut(r3, q.id, { rotationHours: 24 });
	assert.equal((await r3.loadTag(q.id)).rotations, undefined);
});

await test('W-18: snapshots are bounded (5), expire after a note\'s lifetime, and cannot be forged through the PUT body', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0009' }));
	for (const h of [12, 6, 8, 4, 3, 2, 1]) await adminPut(r, tag.id, { rotationHours: h });
	assert.equal((await r.loadTag(tag.id)).rotations.length, 5);
	const r2 = mk(); const t2 = await put(r2, rotating({ id: 'RSET0010', rotations: [{ mode: 'daily', rotationHours: 24, tzOffsetMinutes: 0, rotateHour: 0, until: Date.now() - 9 * DAY }] }));
	await adminPut(r2, t2.id, { rotationHours: 12 });
	assert.equal((await r2.loadTag(t2.id)).rotations.length, 1, 'the 9-day-old snapshot was dropped, the new one added');
	await adminPut(r2, t2.id, { rotations: [{ mode: 'fixed', rotationHours: 0, until: Date.now() }], retired: [{ v: 1, at: 1 }], label: 'ok' });
	const kept = await r2.loadTag(t2.id);
	assert.equal(kept.rotations.length, 1); assert.equal(kept.rotations[0].rotationHours, 24);
	assert.equal(kept.retired, undefined);
});

await test('W-19: the owner-only gate of history deletion still applies to snapshot rooms', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0011' }));
	const d = currentDayIndex(tag, Date.now());
	await putNote(r, tag, d - 2, 1, ID(7));
	await adminPut(r, tag.id, { rotationHours: 12 });
	const t2 = await r.loadTag(tag.id);
	const g = addClient(r, 'g1', { owner: false, channel: 'room.g' }); g.c.tagId = t2.id;
	await r.handleMailboxDelete('g1', { a: 'k', p: [ID(7)], d: d - 2, i: 'k2' });
	assert.equal(g.msgs().filter((m) => m.a === 'q').at(-1).e, 'forbidden');
	assert.equal(mailCount(r), 1);
});

// ---- client -------------------------------------------------------------------------
const { deriveTagKey, deriveTagRoom } = await import('../client/js/util.tags.js');
const { deriveRoomMaterial } = await import('../client/js/util.roomkeys.js');
const SEED = 'S'.repeat(43);
async function client(version) {
	const rd = await makeRoom();
	rd.isOwner = true;
	const keyNow = await deriveTagKey(SEED, 'RSET0001', version);
	rd.tag = { tagId: 'RSET0001', tagKey: keyNow, version, dayIndex: null };
	rd.chat.requestMailboxHistory = (id, cursor) => { (rd.histReq = rd.histReq || []).push({ id, cursor }); return true; };
	localStorage.setItem('nfc_master_seed', SEED);
	return rd;
}
async function sealFor(rd, version, day, obj) {
	const key = await deriveTagKey(SEED, rd.tag.tagId, version);
	const { roomName, password } = await deriveTagRoom(rd.tag.tagId, key, day, version);
	return sealMail((await deriveRoomMaterial(roomName, password)).mailKey, obj);
}

await test('C-1 client: a reply with "next" is followed by another request carrying that cursor (after the pause); no notice yet', async () => {
	const rd = await client(2);
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [], more: false, next: 300 });
	assert.equal(rd.messages.filter((m) => m.type === 'system').length, 0);
	await tick(3500);
	assert.deepEqual(rd.histReq.map((q) => q.cursor), [300]);
});

await test('C-2 client: it gives up after six rounds and says some rooms may not have been checked', async () => {
	const rd = await client(2);
	rd.historyRounds = 5;
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [], more: false, next: 900 });
	await tick(3500);
	assert.equal((rd.histReq || []).length, 0, 'no seventh request');
	assert.ok(rd.messages.some((m) => m.type === 'system' && /may not have been checked/.test(m.text)));
});

await test('C-3 client: reason "items" asks the owner to delete some and does not keep asking; reason "periods" gives the "not checked" line', async () => {
	const a = await client(2);
	await room.receiveMailboxHistory(a, { a: 'h', ok: true, p: [], more: true, w: 'items', next: null });
	assert.ok(a.messages.some((m) => /Delete some/.test(m.text)));
	const b = await client(2);
	await room.receiveMailboxHistory(b, { a: 'h', ok: true, p: [], more: true, w: 'periods', next: null });
	assert.ok(b.messages.some((m) => /may not have been checked/.test(m.text)));
	assert.ok(!b.messages.some((m) => /Delete some/.test(m.text)));
});

await test('C-4 client: a note seen in one slice is not drawn again in the next (the list can shift by a period)', async () => {
	const rd = await client(2);
	const m = await sealFor(rd, 1, null, { n: 'Ann', t: 'once only', ts: Date.now() });
	const grp = [{ d: null, v: 1, n: [{ i: 'dup1', m, t: 1 }] }];
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: grp, more: false });
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: grp, more: false });
	assert.equal(rd.messages.filter((x) => x.type === 'other').length, 1);
});

await test('C-5 source: the 409 has its own message in five languages; the wire carries the cursor; the closed receipt has text', () => {
	const admin = readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
	assert.match(admin, /e\.code === 'version_limit'/);
	const nc = readFileSync(new URL('../client/js/NodeCrypt.js', import.meta.url), 'utf8');
	assert.match(nc, /requestMailboxHistory\(requestId, cursor\)[\s\S]{0,300}msg\.c = cursor/);
	const rm = readFileSync(new URL('../client/js/room.js', import.meta.url), 'utf8');
	assert.match(rm, /closed: t\('system\.tag_link_reset'/);
	const i18n = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	for (const k of ['admin.tag_reset_limit', 'system.mail_history_partial']) assert.equal((i18n.match(new RegExp("'" + k + "':", 'g')) || []).length, 5, k);
});

// ---- documents, site, CSS, deploy.cmd (static checks) ---------------------------------
const readRel = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

await test('S-1 docs: nothing still says a note is deleted when it is read (true since 4.3.23: the owner deletes it, or it expires)', () => {
	const files = ['docs/PRIVACY-POLICY.md', 'site/index.html', 'README.md', 'MANUAL-EN.md', 'MANUAL-ZH.md', 'client/js/util.i18n.js', 'CHANGELOG.md'];
	const stale = /(kept|stored|held|saved)[^.\n]{0,40}until (it is|they are|it has been|they have been) read|deleted (when|once|after) (it is |they are )?read|read[- ]once|burn after reading|读取前最长|读后即删|读过即删|读完即删|阅后即焚/i;
	for (const f of files) {
		let text = readRel(f);
		if (f === 'CHANGELOG.md') text = text.split(/\n## /).filter((sec) => /^\[?4\.3\.(3\d)/.test(sec)).join('\n');   // history of older releases may describe the old behaviour
		const hit = text.match(stale);
		assert.equal(hit, null, f + ' still says: ' + (hit && hit[0]));
	}
});

await test('S-2 README: the suite list names every file npm test runs, gives the right count, and lists nothing npm test does not run', () => {
	const script = JSON.parse(readRel('package.json')).scripts.test;
	const files = [...script.matchAll(/node (test\/[^ ]+)/g)].map((m) => m[1]);
	const readme = readRel('README.md');
	for (const f of files) assert.ok(readme.includes('`' + f + '`'), f + ' is missing from the README list');
	for (const m of readme.matchAll(/`(test\/[^`\s]+\.mjs)`/g)) assert.ok(files.includes(m[1]), m[1] + ' is in the README but not in npm test');
	const words = ['Twenty-six', 'Twenty-seven', 'Thirty-eight', 'Thirty-nine', 'Forty', 'Forty-one', 'Forty-two', 'Thirty-seven', 'Thirty-six', 'Thirty-five'];
	const nums = { 35: 'Thirty-five', 36: 'Thirty-six', 37: 'Thirty-seven', 38: 'Thirty-eight', 39: 'Thirty-nine', 40: 'Forty', 41: 'Forty-one', 42: 'Forty-two' };
	const said = readme.match(/(\w+(?:-\w+)?)\s+suites run with plain Node/);
	assert.ok(said, 'the README states how many suites run');
	assert.equal(said[1].replace(/^\w/, (c) => c.toUpperCase()), nums[files.length] || String(files.length), 'README says ' + said[1] + ', npm test runs ' + files.length);
	assert.ok(words.length > 0);
});

await test('S-3 manuals: the Chinese troubleshooting table has no duplicated row; the English manual uses the real menu names', () => {
	const zh = readRel('MANUAL-ZH.md').split('\n').filter((l) => l.startsWith('| '));
	const keys = zh.map((l) => l.split('|')[1].trim());
	const msgs = keys.filter((k) => k.startsWith('提示'));   // the troubleshooting rows that quote a message
	assert.ok(msgs.length >= 5);
	const dup = msgs.filter((k, i) => msgs.indexOf(k) !== i);
	assert.deepEqual(dup, [], 'duplicated rows: ' + dup.join(' / '));
	assert.doesNotMatch(readRel('MANUAL-ZH.md'), /Lost your owner access\?/, 'no English heading cited in the Chinese manual');
	const en = readRel('MANUAL-EN.md');
	assert.doesNotMatch(en, /Node administration/, 'the tab is called Node Admin');
	assert.doesNotMatch(en, /Settings → Owner\s+credential/, 'there is no "Owner credential" menu');
});

await test('S-4 site: no blank-tab link to nowhere, "Done" returns to step 1, the step count reaches screen readers', () => {
	const site = readRel('site/index.html');
	assert.match(site, /if \(!repoBase\) \{[\s\S]{0,400}target="_blank"[\s\S]{0,200}rel="noopener"/, 'fillRepo strips target/rel from the # links');
	assert.match(site, /if \(wizIndex === steps\.length - 1\) \{[^}]{0,200}showStep\(0\);\s*return;/);
	assert.doesNotMatch(site, /<div class="wizard-nav" aria-hidden/);
	assert.match(site, /<div class="wizard-dots" aria-hidden="true">/);
	assert.match(site, /id="wizardCount" role="status" aria-live="polite"/);
});

await test('S-5 CSS: the warning colours modern.css uses are defined in the light set and in the dark set', () => {
	const modern = readRel('client/css/modern.css');
	const used = [...new Set([...modern.matchAll(/var\((--color-warn-[a-z]+)/g)].map((m) => m[1]))];
	assert.ok(used.length >= 2);
	const sys = readRel('client/css/system-ui.css');
	const darkAt = sys.indexOf('@media (prefers-color-scheme: dark)');
	for (const name of used) {
		const first = sys.indexOf(name + ':');
		assert.ok(first > 0 && first < darkAt, name + ' is not defined in the light :root');
		assert.ok(sys.indexOf(name + ':', darkAt) > darkAt, name + ' is not defined in the dark set');
	}
});

await test('S-6 deploy.cmd: the address is a word that starts with https:// and contains .workers.dev; CRLF kept', () => {
	const cmd = readFileSync(new URL('../deploy.cmd', import.meta.url), 'latin1');
	assert.match(cmd, /for %%U in \(!LINE!\) do \(/);
	assert.match(cmd, /"!TOK:~0,8!"=="https:\/\/"/);
	assert.match(cmd, /"!TOK:\.workers\.dev=!"=="!TOK!"/);
	assert.doesNotMatch(cmd, /tokens=1 delims= /, 'the first word of the line is no longer taken blindly');
	assert.equal((cmd.match(/\r\n/g) || []).length, (cmd.match(/\n/g) || []).length);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.31 revoke, purge, slices, rotation edits');
