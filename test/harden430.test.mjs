// 4.3.30 — a reset must not make the notes already left under the old link unreadable.
//  - the owner is shown notes from the link versions a reset retired (fixed and rotating tags)
//  - reading them needs only the master seed (the backup has it), never a new key
//  - deleting one is owner-only and bound to versions/periods the Worker would list
//  - "Reset and delete old notes" removes them; a plain reset keeps them until they expire
//  - versions retired longer ago than a note's lifetime are not probed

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
const { deriveTagRoom } = await import('../client/js/util.tags.js');
const { deriveRoomMaterial } = await import('../client/js/util.roomkeys.js');

console.log('\nv4.3.30 notes survive a link reset');

const DAY = 24 * 3600 * 1000;
const T = (over = {}) => ({ id: 'RSET0001', mode: 'fixed', rotationHours: 0, tzOffsetMinutes: 0, rotateHour: 0, validDays: 0, enabled: true, version: 1, ...over });
const rotating = (over = {}) => T({ mode: 'daily', rotationHours: 24, validDays: 1, ...over });
async function put(r, tag) { await r.state.storage.put('tag:' + tag.id, tag); return tag; }
const hashOf = (tag, day, ver) => sha256Hex(tagRoomName(tag.id, day, ver));
const putNote = (r, tag, day, ver, id, extra = {}) => r.state.storage.put('mb:' + hashOf(tag, day, ver) + '.' + 'a'.repeat(64) + ':' + id, { id, d: '', m: 'ct-' + id, ts: Date.now(), ...extra });
function ownerOf(r, tag, id = 'o1') { const h = addClient(r, id, { owner: true, channel: 'cur.' + id }); h.c.tagId = tag.id; return h; }
const lastH = (h) => h.msgs().filter((m) => m.a === 'h').at(-1);
const lastK = (h) => h.msgs().filter((m) => m.a === 'q' && m.k === 'del').at(-1);
// Drive the real admin route (auth is checked one level above, in handleApi).
async function adminReset(r, id, body) {
	return adminCall(r, 'POST', '/api/admin/tag/' + id + '/reset', body);
}
function adminCall(r, method, path, body) {
	const url = new URL('https://node.example' + path);
	const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
	return r.handleAdmin(request, url, method, path);
}

await test('R-1: a fixed tag, reset once: the owner is shown the old link\'s note, tagged with its version', async () => {
	const r = mk(); let tag = await put(r, T());
	await putNote(r, tag, null, 1, 'n1');
	tag = await put(r, { ...tag, version: 2, retired: [{ v: 1, at: Date.now() }] });
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h1' });
	const rep = lastH(o);
	assert.equal(rep.ok, true);
	assert.deepEqual(rep.p.map((g) => [g.v, g.d, g.n.map((x) => x.i)]), [[1, null, ['n1']]]);
});

await test('R-2: a note under the CURRENT version of a fixed tag is not in the history (it is delivered on joining)', async () => {
	const r = mk(); const tag = await put(r, T({ version: 3 }));
	await putNote(r, tag, null, 3, 'cur');
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h1' });
	assert.deepEqual(lastH(o).p, []);
});

await test('R-3: rotating tag after a reset: every recent period of the old version is listed, plus earlier periods of the new one', async () => {
	const r = mk(); let tag = await put(r, rotating({ id: 'RSET0002' }));
	const d = currentDayIndex(tag, Date.now());
	assert.ok(d >= 3);
	await putNote(r, tag, d, 1, 'today-old');
	await putNote(r, tag, d - 2, 1, 'older-old');
	tag = await put(r, { ...tag, version: 2, retired: [{ v: 1, at: Date.now() }] });
	await putNote(r, tag, d - 1, 2, 'yest-new');
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h1' });
	const got = lastH(o).p.map((g) => g.v + '/' + g.d + ':' + g.n.map((x) => x.i)).sort();
	assert.deepEqual(got, [`1/${d - 2}:older-old`, `1/${d}:today-old`, `2/${d - 1}:yest-new`].sort());
});

await test('R-4: only the owner can list or delete them; a visitor gets "forbidden" and nothing is removed', async () => {
	const r = mk(); let tag = await put(r, T());
	const id = '20260101000000-0000000c';
	await putNote(r, tag, null, 1, id);
	tag = await put(r, { ...tag, version: 2, retired: [{ v: 1, at: Date.now() }] });
	const g = addClient(r, 'g1', { owner: false, channel: 'cur.g1' }); g.c.tagId = tag.id;
	await r.handleMailboxHistory('g1', { a: 'h', i: 'x' });
	assert.equal(lastH(g).ok, false); assert.equal(lastH(g).e, 'forbidden');
	await r.handleMailboxDelete('g1', { a: 'k', p: [id], v: 1, i: 'd' });
	assert.equal(lastK(g).ok, false); assert.equal(lastK(g).e, 'forbidden');
	assert.equal(mailKeys(r).length, 1, 'the note is still there');
	// and the same request from the owner does remove it (so the check above is not vacuous)
	const o = ownerOf(r, tag, 'o9');
	await r.handleMailboxDelete('o9', { a: 'k', p: [id], v: 1, i: 'd2' });
	assert.equal(lastK(o).ok, true); assert.equal(mailKeys(r).length, 0);
});

await test('R-5: deleting an old-version note works for the owner, and only inside the listed window', async () => {
	const r = mk(); let tag = await put(r, T());
	const id = '20260101000000-0000000a';
	await putNote(r, tag, null, 1, id);
	tag = await put(r, { ...tag, version: 4, retired: [{ v: 1, at: Date.now() }, { v: 2, at: Date.now() }, { v: 3, at: Date.now() }] });
	const o = ownerOf(r, tag);
	// version 7 was never a version of this tag; version 0 / non-integers are refused
	for (const v of [7, 0, -1, 1.5, 'x', 4]) {
		await r.handleMailboxDelete('o1', { a: 'k', p: [id], v, i: 'bad' + v });
		assert.equal(lastK(o).ok, false, 'refused for v=' + v);
	}
	assert.equal(mailKeys(r).length, 1, 'nothing removed by a refused request');
	await r.handleMailboxDelete('o1', { a: 'k', p: [id], v: 1, i: 'good' });
	assert.equal(lastK(o).ok, true);
	assert.equal(mailKeys(r).length, 0);
});

await test('R-6: a day-only delete (a 4.3.24 client) still means "this version"', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0003' }));
	const d = currentDayIndex(tag, Date.now());
	const id = '20260101000000-0000000b';
	await putNote(r, tag, d - 1, 1, id);
	const o = ownerOf(r, tag);
	await r.handleMailboxDelete('o1', { a: 'k', p: [id], d: d - 1, i: 'k' });
	assert.equal(lastK(o).ok, true); assert.equal(mailKeys(r).length, 0);
});

await test('R-7: a version retired longer ago than a note lives is not probed; an unrecorded one (reset before this release) still is', async () => {
	const r = mk(); let tag = await put(r, T());
	await putNote(r, tag, null, 1, 'ancient');
	await putNote(r, tag, null, 2, 'unrecorded');
	tag = await put(r, { ...tag, version: 3, retired: [{ v: 1, at: Date.now() - 9 * DAY }] });
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.deepEqual(lastH(o).p.map((g) => g.v), [2], 'v1 (retired 9 days ago) skipped, v2 (no record) listed');
});

await test('R-8: older versions are not capped at 10 any more (4.3.31): every version not known to be expired is looked at', async () => {
	const r = mk(); const tag = await put(r, T({ version: 30 }));
	for (const v of [29, 20, 19, 10]) await putNote(r, tag, null, v, 'v' + v);
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	assert.deepEqual(lastH(o).p.map((g) => g.v).sort((a, b) => a - b), [10, 19, 20, 29]);
	assert.equal(lastH(o).more, false);
});

await test('R-8b: rotating tag, 1-hour periods, ten retired versions: the list is read in slices ("next"), not cut and not reported as "more"', async () => {
	const r = mk(); const tag = await put(r, rotating({ id: 'RSET0004', rotationHours: 1, version: 11, tzOffsetMinutes: 0 }));
	const o = ownerOf(r, tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h' });
	const rep = lastH(o);
	assert.equal(rep.ok, true);
	assert.equal(rep.more, false, 'slices still to come are not a reason for "more"');
	assert.ok(Number.isInteger(rep.next) && rep.next > 0, 'the reply carries a cursor for the next slice');
});

await test('R-9: purge: "reset and delete old notes" removes every note under the retired versions, and a plain reset removes none', async () => {
	const r = mk(); const tag = await put(r, T());
	await putNote(r, tag, null, 1, 'a'); await putNote(r, tag, null, 1, 'b');
	const plain = await adminReset(r, tag.id, {});
	assert.equal(plain.status, 200);
	assert.equal(mailKeys(r).length, 2, 'a plain reset keeps the notes');
	assert.equal((await r.loadTag(tag.id)).version, 2);
	assert.deepEqual((await r.loadTag(tag.id)).retired.map((x) => x.v), [1]);
	const purged = await adminReset(r, tag.id, { purge: true });
	assert.equal((await purged.json()).purged, true);
	assert.equal(mailKeys(r).length, 0, 'the purge removed the notes under v1');
});

await test('R-10: a purge never touches the new version\'s own mailbox, nor another tag\'s', async () => {
	const r = mk(); const tag = await put(r, T());
	const other = await put(r, T({ id: 'RSET0099' }));
	await putNote(r, tag, null, 1, 'old');
	await putNote(r, tag, null, 2, 'new');
	await putNote(r, other, null, 1, 'other');
	await adminReset(r, tag.id, { purge: true });
	const left = mailKeys(r).map((k) => k.split(':').pop()).sort();
	assert.deepEqual(left, ['new', 'other']);
});

await test('R-11: a purge larger than one storage delete (128 keys) still removes everything', async () => {
	const r = mk(); const tag = await put(r, T());
	for (let i = 0; i < 300; i++) await putNote(r, tag, null, 1, String(i).padStart(14, '0') + '-0000000a');
	const orig = r.state.storage.delete.bind(r.state.storage);
	let biggest = 0;
	r.state.storage.delete = async (k) => { biggest = Math.max(biggest, [].concat(k).length); return orig(k); };
	await adminReset(r, tag.id, { purge: true });
	assert.equal(mailKeys(r).length, 0);
	assert.ok(biggest <= 128, 'no delete call carried more than 128 keys (was ' + biggest + ')');
});

await test('R-12: a PUT that edits the tag keeps the retired record', async () => {
	const r = mk(); const tag = await put(r, T({ version: 2, retired: [{ v: 1, at: Date.now() }] }));
	const res = await adminCall(r, 'PUT', '/api/admin/tag/' + tag.id, { label: 'Front door' });
	assert.equal(res.status, 200);
	assert.deepEqual((await r.loadTag(tag.id)).retired.map((x) => x.v), [1]);
});

// ---- client ---------------------------------------------------------------------
const { deriveTagKey } = await import('../client/js/util.tags.js');
const SEED = 'S'.repeat(43);
async function client(version, { seed = true } = {}) {
	const rd = await makeRoom();
	rd.isOwner = true;
	const keyNow = await deriveTagKey(SEED, 'RSET0001', version);
	rd.tag = { tagId: 'RSET0001', tagKey: keyNow, version, dayIndex: null };
	rd.chat.requestMailboxHistory = (id) => { (rd.histReq = rd.histReq || []).push(id); return true; };
	rd.chat.deleteMailbox = (ids, id, day, ver) => { rd.deleted.push({ ids, id, day, ver }); return true; };
	if (seed) localStorage.setItem('nfc_master_seed', SEED); else localStorage.removeItem('nfc_master_seed');
	return rd;
}
async function sealFor(rd, version, day, obj) {
	const key = await deriveTagKey(SEED, rd.tag.tagId, version);
	const { roomName, password } = await deriveTagRoom(rd.tag.tagId, key, day, version);
	return sealMail((await deriveRoomMaterial(roomName, password)).mailKey, obj);
}

await test('R-13 client: a note under an older link version is read with that version\'s key, derived from the seed', async () => {
	const rd = await client(3);
	const m1 = await sealFor(rd, 1, null, { n: 'Ann', t: 'left before the first reset', ts: Date.now() - DAY });
	const m2 = await sealFor(rd, 2, null, { n: 'Bob', t: 'left before the second reset', ts: Date.now() - 3600000 });
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [{ d: null, v: 2, n: [{ i: 'n2', m: m2, t: 1 }] }, { d: null, v: 1, n: [{ i: 'n1', m: m1, t: 1 }] }], more: false });
	const others = rd.messages.filter((m) => m.type === 'other');
	assert.deepEqual(others.map((m) => m.text), ['left before the first reset', 'left before the second reset'], 'oldest version first');
	assert.deepEqual(others.map((m) => m.mailVer), [1, 2]);
	assert.ok(rd.messages.some((m) => m.type === 'system' && /earlier link of this sticker/.test(m.text)), 'the intro names the older link');
	assert.equal(rd.deleted.length, 0, 'reading deletes nothing');
});

await test('R-14 client: without the master seed an older version\'s notes are reported unreadable, never shown, never deleted', async () => {
	const rd = await client(2, { seed: false });
	const m1 = await sealFor(rd, 1, null, { n: 'Ann', t: 'secret', ts: Date.now() });
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [{ d: null, v: 1, n: [{ i: 'n1', m: m1, t: 1 }] }], more: false });
	assert.equal(rd.messages.filter((m) => m.type === 'other').length, 0);
	assert.ok(rd.messages.some((m) => m.type === 'system' && /could not be read/.test(m.text)));
	assert.equal(rd.deleted.length, 0);
	assert.equal(localStorage.getItem('nfc_master_seed'), null, 'looking did not invent a new seed');
});

await test('R-15 client: a current-version group with no v (4.3.24 Worker) still reads; the delete names the version only for older ones', async () => {
	const rd = await client(1);
	rd.tag.dayIndex = 100;
	const key = rd.tag.tagKey;
	const { roomName, password } = await deriveTagRoom(rd.tag.tagId, key, 99, 1);
	const m = await sealMail((await deriveRoomMaterial(roomName, password)).mailKey, { n: 'Cy', t: 'yesterday', ts: Date.now() });
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [{ d: 99, n: [{ i: 'c1', m, t: 1 }] }], more: false });
	const shown = rd.messages.filter((x) => x.type === 'other');
	assert.equal(shown.length, 1);
	assert.equal(shown[0].mailVer, undefined);
	assert.equal(shown[0].mailDay, 99);
});

await test('R-16 client: the owner of a fixed tag now asks for history, once', async () => {
	const rd = await client(2);
	assert.equal(room.requestMailboxHistory(rd), true);
	assert.equal(room.requestMailboxHistory(rd), false);
});

await test('R-17 source: reset UI offers both choices, says old notes are kept, and the wire carries the version', () => {
	const admin = readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
	assert.match(admin, /doReset\(false\)/); assert.match(admin, /doReset\(true\)/);
	assert.match(admin, /body\.purge = true/);
	const nc = readFileSync(new URL('../client/js/NodeCrypt.js', import.meta.url), 'utf8');
	assert.match(nc, /deleteMailbox\(ids, requestId, day, version\)[\s\S]{0,400}msg\.v = version/);
	const i18n = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	for (const k of ['admin.tag_reset_purge', 'admin.tag_reset_purge_confirm', 'admin.tag_reset_done_purged', 'admin.tag_reset_purge_partial', 'system.mail_history_old_intro']) {
		assert.equal((i18n.match(new RegExp("'" + k + "':", 'g')) || []).length, 5, k + ' in five languages');
	}
	assert.equal((i18n.match(/stay readable|auf Ihr|seguirán|restent lisibles|bleiben für Sie lesbar|仍可在到期前查看|puedes leer|podrás leerlos/g) || []).length >= 5, true, 'the plain-reset confirm says old notes stay readable (all languages)');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.30 notes survive a link reset');
