// 4.3.24 — second gate of plan V1.5: the owner reads notes left in earlier
// rotation periods of a tag.
//  - the Worker lists ciphertext for past periods, owner only, bounded by the
//    note lifetime and 60 periods, independent of the tag's validDays
//  - the owner's browser derives each period's key and reads them
//  - deleting an earlier period's note is owner-only and window-bound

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

console.log('\nv4.3.24 mailbox history');

const DAY = 24 * 3600 * 1000;
const baseTag = { id: 'HIST0001', mode: 'daily', rotationHours: 24, tzOffsetMinutes: 0, rotateHour: 0, validDays: 1, enabled: true, version: 1 };
async function withTag(r, over = {}) { const tag = { ...baseTag, ...over }; await r.state.storage.put('tag:' + tag.id, tag); return tag; }
const roomKey = (tag, day) => 'mb:' + sha256Hex(tagRoomName(tag.id, day, tag.version)) + '.' + 'a'.repeat(64);
const histNote = (r, tag, day, id, extra = {}) => r.state.storage.put(roomKey(tag, day) + ':' + id, { id, d: '', m: 'ct-' + id, ts: Date.now(), ...extra });
const today = (tag) => currentDayIndex(tag, Date.now());
function addOwner(r, id, tag, { owner = true, device = '' } = {}) {
	const h = addClient(r, id, { owner, channel: 'cur.' + id, device });
	h.c.tagId = tag.id;
	return h;
}
const lastH = (h) => h.msgs().filter((m) => m.a === 'h').at(-1);

await test('H-1: the owner gets earlier days\' notes, even though validDays=1 forbids joining those rooms', async () => {
	const r = mk(); const tag = await withTag(r, { validDays: 1 }); const d = today(tag);
	await histNote(r, tag, d - 1, ID(1)); await histNote(r, tag, d - 3, ID(2)); await histNote(r, tag, d - 3, ID(3));
	await histNote(r, tag, d, ID(4));                       // today's note belongs to the normal delivery, not history
	const o = addOwner(r, 'o1', tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'h-1' });
	const m = lastH(o);
	assert.equal(m.ok, true); assert.equal(m.r, 'h-1'); assert.equal(m.more, false);
	assert.deepEqual(m.p.map((g) => g.d).sort(), [d - 3, d - 1].sort());
	assert.deepEqual(m.p.find((g) => g.d === d - 3).n.map((x) => x.i).sort(), [ID(2), ID(3)]);
	assert.ok(!JSON.stringify(m).includes(ID(4)), 'today is not part of history');
	assert.equal(mailKeys(r).length, 4, 'listing deletes nothing');
});

await test('H-2: a visitor gets nothing and a refusal', async () => {
	const r = mk(); const tag = await withTag(r); const d = today(tag);
	await histNote(r, tag, d - 1, ID(1));
	const g = addOwner(r, 'g1', tag, { owner: false });
	await r.handleMailboxHistory('g1', { a: 'h', i: 'x' });
	const m = lastH(g);
	assert.equal(m.ok, false); assert.equal(m.e, 'forbidden');
	assert.ok(!JSON.stringify(m).includes('ct-'), 'no ciphertext leaks to a visitor');
});

await test('H-3: the window is the note lifetime (7 daily periods); older and expired notes are not returned', async () => {
	const r = mk(); const tag = await withTag(r); const d = today(tag);
	await histNote(r, tag, d - 7, ID(1));                   // last period a note can still be alive in
	await histNote(r, tag, d - 8, ID(2));                   // outside the window
	await histNote(r, tag, d - 2, ID(3), { ts: Date.now() - 8 * DAY });   // expired
	const o = addOwner(r, 'o1', tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'w' });
	const m = lastH(o);
	assert.deepEqual(m.p.map((g) => g.d), [d - 7]);
	assert.ok(!mailKeys(r).some((k) => k.endsWith(ID(3))), 'the expired note was swept');
});

await test('H-4: hourly rotation is capped at 60 periods; a fixed tag has no history', async () => {
	const r = mk(); const tag = await withTag(r, { id: 'HIST0002', rotationHours: 1 }); const d = today(tag);
	await histNote(r, tag, d - 60, ID(1)); await histNote(r, tag, d - 61, ID(2));
	const o = addOwner(r, 'o1', tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'c' });
	assert.deepEqual(lastH(o).p.map((g) => g.d), [d - 60]);
	const fixed = await withTag(r, { id: 'HIST0003', mode: 'fixed', rotationHours: 0 });
	const f = addOwner(r, 'o2', fixed);
	await r.handleMailboxHistory('o2', { a: 'h', i: 'f' });
	assert.deepEqual(lastH(f).p, []);
});

await test('H-5: another tag\'s notes and the owner\'s own device\'s notes are not returned', async () => {
	const r = mk(); const tag = await withTag(r); const d = today(tag);
	const other = await withTag(r, { id: 'HIST0009' });
	await histNote(r, other, d - 1, ID(1));
	await histNote(r, tag, d - 1, ID(2), { d: 'dev-owner' });
	await histNote(r, tag, d - 1, ID(3));
	const o = addOwner(r, 'o1', tag, { device: 'dev-owner' });
	await r.handleMailboxHistory('o1', { a: 'h', i: 't' });
	const ids = lastH(o).p.flatMap((g) => g.n.map((x) => x.i));
	assert.deepEqual(ids, [ID(3)]);
});

await test('H-6: at most 100 notes come back, with a "more" flag; a second request within 3 s is refused', async () => {
	const r = mk(); const tag = await withTag(r); const d = today(tag);
	for (let day = 1; day <= 7; day++) for (let i = 0; i < 20; i++) await histNote(r, tag, d - day, ID(day * 100 + i));
	const o = addOwner(r, 'o1', tag);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'm' });
	const m = lastH(o);
	assert.equal(m.p.reduce((n, g) => n + g.n.length, 0), 100);
	assert.equal(m.more, true);
	await r.handleMailboxHistory('o1', { a: 'h', i: 'm2' });
	assert.equal(lastH(o).e, 'busy');
});

await test('H-7: the owner deletes an earlier day\'s note; a visitor cannot; a day outside the window is refused', async () => {
	const r = mk(); const tag = await withTag(r); const d = today(tag);
	await histNote(r, tag, d - 2, ID(1)); await histNote(r, tag, d - 2, ID(2)); await histNote(r, tag, d - 4, ID(3)); await histNote(r, tag, d - 9, ID(4));
	const o = addOwner(r, 'o1', tag); const g = addOwner(r, 'g1', tag, { owner: false });
	await r.handleMailboxDelete('g1', { a: 'k', p: [ID(1)], d: d - 2, i: 'v' });
	assert.equal(mailKeys(r).length, 4, 'a visitor deletes nothing');
	assert.equal(g.msgs().at(-1).e, 'forbidden');
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(1)], d: d - 2, i: 'o' });
	assert.deepEqual(mailKeys(r).map((k) => k.slice(-23)).sort(), [ID(2), ID(3), ID(4)].sort());
	assert.equal(o.msgs().at(-1).ok, true);
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(4)], d: d - 9, i: 'o2' });
	assert.equal(o.msgs().at(-1).ok, false); assert.equal(o.msgs().at(-1).e, 'forbidden');
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(3)], d: d - 2, i: 'o3' });   // right id, wrong day
	assert.equal(mailKeys(r).length, 3, 'an id only matches inside the named day');
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(3)], d: 'abc', i: 'o4' });
	assert.equal(mailKeys(r).length, 3); assert.equal(o.msgs().at(-1).ok, false);
});

await test('H-8: an owner connection that is not in a tag room asks for history and gets an empty list', async () => {
	const r = mk();
	const o = addClient(r, 'o1', { owner: true });
	await r.handleMailboxHistory('o1', { a: 'h', i: 'n' });
	assert.deepEqual(lastH(o).p, []);
});

// ---- client ---------------------------------------------------------------------
async function histRoom(tag) {
	const rd = await makeRoom();
	rd.isOwner = true;
	rd.tag = { tagId: tag.id, tagKey: 'k'.repeat(24), version: 1, dayIndex: 100 };
	rd.chat.requestMailboxHistory = (id) => { (rd.histReq = rd.histReq || []).push(id); return true; };
	rd.chat.deleteMailbox = (ids, id, day) => { rd.deleted.push({ ids, id, day }); return true; };
	return rd;
}
async function sealForDay(rd, day, obj) {
	const { roomName, password } = await deriveTagRoom(rd.tag.tagId, rd.tag.tagKey, day, rd.tag.version);
	return sealMail((await deriveRoomMaterial(roomName, password)).mailKey, obj);
}

await test('H-9 client: earlier notes are read with each day\'s own key, marked with their day, and nothing is deleted', async () => {
	const rd = await histRoom(baseTag);
	const a = await sealForDay(rd, 98, { n: 'Ann', t: 'two days ago', ts: Date.now() - 2 * DAY });
	const b = await sealForDay(rd, 99, { n: 'Bob', t: 'yesterday', ts: Date.now() - DAY });
	const wrong = await sealForDay(rd, 50, { n: 'Eve', t: 'wrong day key', ts: Date.now() });
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [{ d: 99, n: [{ i: 'n2', m: b, t: 1 }] }, { d: 98, n: [{ i: 'n1', m: a, t: 1 }, { i: 'n3', m: wrong, t: 1 }] }], more: false });
	const others = rd.messages.filter((m) => m.type === 'other');
	assert.deepEqual(others.map((m) => m.text), ['two days ago', 'yesterday'], 'oldest period first; the note sealed under another day\'s key is not shown');
	assert.deepEqual(others.map((m) => m.mailDay), [98, 99]);
	assert.equal(rd.deleted.length, 0);
	assert.ok(rd.messages.some((m) => m.type === 'system' && /could not be read/.test(m.text)), 'unreadable note is reported, not hidden');
	// the same list again shows nothing new
	await room.receiveMailboxHistory(rd, { a: 'h', ok: true, p: [{ d: 99, n: [{ i: 'n2', m: b, t: 1 }] }], more: false });
	assert.equal(rd.messages.filter((m) => m.type === 'other').length, 2);
});

await test('H-10 client: history is requested once, only by an owner in a rotating tag room; a refusal shows nothing', async () => {
	const rd = await histRoom(baseTag);
	assert.equal(room.requestMailboxHistory(rd), true);
	assert.equal(room.requestMailboxHistory(rd), false, 'not asked twice');
	assert.equal(rd.histReq.length, 1);
	const v = await histRoom(baseTag); v.isOwner = false;
	assert.equal(room.requestMailboxHistory(v), false);
	const f = await histRoom(baseTag); f.tag.dayIndex = null;
	// 4.3.30: a fixed tag has no earlier periods, but a reset leaves notes under its old
	// link versions, so the owner asks too (the Worker answers with nothing if there are none).
	assert.equal(room.requestMailboxHistory(f), true, 'fixed tag: asks, for notes under older link versions');
	await room.receiveMailboxHistory(v, { a: 'h', ok: false, e: 'forbidden' });
	assert.equal(v.messages.filter((m) => m.type === 'other').length, 0);
	assert.equal(v.messages.length, 0, 'a refusal is silent');
});

await test('source: only owner-gated code answers history; new strings exist in five languages', () => {
	const w = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
	assert.match(w, /if \(!client\.isOwner\) return reply\(\{ ok: false, e: 'forbidden' \}\);/);
	assert.match(w, /if \(!client \|\| !client\.isOwner \|\| !client\.tagId\) return null;/);
	const i = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	for (const k of ['system.mail_history_intro', 'system.mail_history_more', 'system.mail_history_failed']) assert.equal(i.split("'" + k + "'").length - 1, 5, k);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.24 mailbox history');
