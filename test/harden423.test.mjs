// 4.3.23 — first gate of plan V1.5: the offline-message mailbox.
//  N-04  only the node owner receives or deletes notes
//  N-05  reading does not delete; the owner deletes explicitly
//  N-12  "saved" is shown only after the Worker's receipt for that request
//  N-13  a note that cannot be decrypted is never deleted
//  plus: writes cannot exceed the capacity under concurrency; a full box
//  alerts the owner once; the size limit fits the worst client-side note.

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

console.log('\nv4.3.23 mailbox');

await test('N-04: a visitor who joins the channel is delivered nothing; the owner is', async () => {
	const r = mk();
	await note(r, 'chan1', ID(1)); await note(r, 'chan1', ID(2));
	const guest = addClient(r, 'g1', { owner: false });
	const owner = addClient(r, 'o1', { owner: true });
	await r.deliverMailbox('g1');
	assert.equal(guest.sent.length, 0, 'visitor must not receive notes');
	await r.deliverMailbox('o1');
	const m = owner.msgs();
	assert.equal(m.length, 1);
	assert.equal(m[0].a, 'b');
	assert.deepEqual(m[0].p.map((x) => x.i).sort(), [ID(1), ID(2)]);
});

await test('N-05: delivering does not delete; a second owner connection sees the same notes', async () => {
	const r = mk();
	await note(r, 'chan1', ID(1));
	const a = addClient(r, 'o1', { owner: true });
	const b = addClient(r, 'o2', { owner: true });
	await r.deliverMailbox('o1');
	await r.deliverMailbox('o2');
	assert.equal(a.msgs()[0].p.length, 1);
	assert.equal(b.msgs()[0].p.length, 1);
	assert.equal(mailKeys(r).length, 1, 'still stored after two reads');
});

await test('N-04: a visitor cannot delete notes; the refusal says so', async () => {
	const r = mk();
	await note(r, 'chan1', ID(1)); await note(r, 'chan1', ID(2));
	const guest = addClient(r, 'g1', { owner: false });
	await r.handleMailboxDelete('g1', { a: 'k', p: [ID(1), ID(2)], i: 'req-x' });
	assert.equal(mailKeys(r).length, 2, 'notes survive a visitor delete');
	const reply = guest.msgs().at(-1);
	assert.equal(reply.a, 'q'); assert.equal(reply.ok, false); assert.equal(reply.e, 'forbidden'); assert.equal(reply.r, 'req-x'); assert.equal(reply.k, 'del');
});

await test('N-05: the owner deletes explicitly, only in their own channel, and gets a receipt', async () => {
	const r = mk();
	await note(r, 'chan1', ID(1)); await note(r, 'chan1', ID(2)); await note(r, 'other', ID(3));
	const owner = addClient(r, 'o1', { owner: true });
	await r.handleMailboxDelete('o1', { a: 'k', p: [ID(1), ID(3), 'not-an-id'], i: 'req-d' });
	assert.deepEqual(mailKeys(r).sort(), ['mb:chan1:' + ID(2), 'mb:other:' + ID(3)].sort(), 'only the named note in this channel is gone');
	const reply = owner.msgs().at(-1);
	assert.equal(reply.ok, true); assert.equal(reply.r, 'req-d'); assert.equal(reply.k, 'del');
});

await test('N-12: a stored note gets a receipt carrying the request id; a refused one says why', async () => {
	const r = mk();
	const g = addClient(r, 'g1');
	await r.handleMailboxPut('g1', { a: 'p', m: 'ciphertext', i: 'req-1' });
	const ok = g.msgs().at(-1);
	assert.equal(ok.a, 'q'); assert.equal(ok.ok, true); assert.equal(ok.r, 'req-1'); assert.equal(ok.k, 'put'); assert.ok(ok.i, 'server note id');
	assert.equal(mailKeys(r).length, 1);
	await r.handleMailboxPut('g1', { a: 'p', m: 'x'.repeat(9001), i: 'req-2' });
	const big = g.msgs().at(-1);
	assert.equal(big.ok, false); assert.equal(big.e, 'size'); assert.equal(big.r, 'req-2');
	assert.equal(mailKeys(r).length, 1, 'oversized note not stored');
});

await test('capacity holds under concurrency: 30 simultaneous notes store exactly 20 and refuse 10', async () => {
	const r = mk(1);                       // every storage call yields, as in the real runtime
	const ids = [], clients = [];
	for (let i = 0; i < 30; i++) { ids.push('g' + i); clients.push(addClient(r, 'g' + i, { channel: 'chanC' })); }
	// each visitor believes they are alone: give each its own view of "others" by separate channels is wrong,
	// so the others-check is bypassed the same way the real flow does for one visitor at a time
	r.isClientInChannel = () => false;
	await Promise.all(ids.map((id, i) => r.handleMailboxPut(id, { a: 'p', m: 'ct' + i, i: 'q' + i })));
	assert.equal(mailKeys(r).length, 20, 'never more than MAILBOX_MAX');
	const replies = clients.map((c) => c.msgs().at(-1));
	assert.equal(replies.filter((x) => x.ok).length, 20);
	assert.equal(replies.filter((x) => !x.ok && x.e === 'full').length, 10);
});

await test('a full box is never overwritten and reading does not free space', async () => {
	const r = mk();
	r.isClientInChannel = () => false;
	for (let i = 1; i <= 20; i++) await note(r, 'chan1', ID(i));
	const owner = addClient(r, 'o1', { owner: true });
	const g = addClient(r, 'g1');
	await r.deliverMailbox('o1');
	await r.handleMailboxPut('g1', { a: 'p', m: 'new', i: 'req-n' });
	assert.equal(g.msgs().at(-1).e, 'full');
	assert.equal(mailKeys(r).length, 20);
	assert.ok(!mailKeys(r).some((k) => r.state.storage.map.get(k).m === 'new'));
});

await test('a full box alerts the owner once per hour, with no message text', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		r.isClientInChannel = () => false;
		const node = await r.loadNode();
		node.notifyUrl = 'https://discord.com/api/webhooks/1/abc'; node.notifyLang = 'zh';
		await r.state.storage.put('node', node);
		for (let i = 1; i <= 20; i++) await note(r, 'chan1', ID(i));
		const g = addClient(r, 'g1');
		await r.handleMailboxPut('g1', { a: 'p', m: 'secret words', i: 'a' });
		await r.handleMailboxPut('g1', { a: 'p', m: 'secret words', i: 'b' });
		await tick(5);
		assert.equal(calls.length, 1, 'one alert for two refusals');
		const body = JSON.parse(calls[0].body);
		assert.match(body.content, /信箱已满/);
		assert.ok(!/secret words/.test(calls[0].body));
	} finally { globalThis.fetch = prev; }
});

await test('expired notes are swept and do not count toward the cap', async () => {
	const r = mk();
	r.isClientInChannel = () => false;
	const old = Date.now() - 8 * 24 * 3600 * 1000;
	for (let i = 1; i <= 20; i++) await note(r, 'chan1', ID(i), { ts: old });
	const g = addClient(r, 'g1');
	await r.handleMailboxPut('g1', { a: 'p', m: 'fresh', i: 'f' });
	assert.equal(g.msgs().at(-1).ok, true);
	assert.equal(mailKeys(r).length, 1);
});

await test('size: the worst note the client allows fits the Worker limit', async () => {
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
	const worstText = '\u0001'.repeat(1000);                       // every character escapes to 6 bytes
	const cjkName = '\u4e2d'.repeat(MAX_NAME);
	const a = await sealMail(key, { n: cjkName, t: worstText, ts: Date.now() });
	const b = await sealMail(key, { n: cjkName, t: '\ud83d\ude00'.repeat(500), ts: Date.now() });   // 500 emoji = 1000 UTF-16 units
	const src = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
	const limit = Number(/const MAILBOX_MAX_CHARS = (\d+);/.exec(src)[1]);
	assert.ok(a.length <= limit, 'worst case ' + a.length + ' > ' + limit);
	assert.ok(b.length <= limit, 'emoji case ' + b.length + ' > ' + limit);
});

// ---- Client ------------------------------------------------------------------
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

await test('N-12 client: "done" resolves only on the receipt for that request id', async () => {
	const rd = await makeRoom();
	const left = room.leaveOfflineMessage(rd, 'hello');
	assert.equal(left.ok, true);
	let settled = null;
	left.done.then((r) => { settled = r; });
	await tick(20);
	assert.equal(rd.sent.length, 1);
	assert.equal(settled, null, 'nothing is confirmed before a receipt');
	room.handleMailboxReply(rd, { a: 'q', ok: true, r: 'some-other-request', k: 'put' });
	await tick(5);
	assert.equal(settled, null, 'another request\'s receipt is not ours');
	room.handleMailboxReply(rd, { a: 'q', ok: true, r: rd.sent[0].id, k: 'put' });
	await tick(5);
	assert.deepEqual(settled, { ok: true });
});

await test('N-12 client: a refusal, a dropped connection and a timeout all report "not saved"', async () => {
	const rd = await makeRoom();
	const l1 = room.leaveOfflineMessage(rd, 'one');
	await tick(20);
	room.handleMailboxReply(rd, { a: 'q', ok: false, e: 'full', r: rd.sent[0].id, k: 'put' });
	const r1 = await l1.done;
	assert.equal(r1.ok, false); assert.ok(r1.msg.length > 0);
	const l2 = room.leaveOfflineMessage(rd, 'two');
	await tick(20);
	room.failPendingMail(rd);
	assert.equal((await l2.done).ok, false);
	assert.equal(rd.mailPending.size, 0);
	rd.chat.putMailbox = () => false;
	const l3 = room.leaveOfflineMessage(rd, 'three');
	assert.equal((await l3.done).ok, false, 'send failure is reported at once');
});

await test('N-13 client: an undecryptable note is neither shown nor deleted; a good one is shown and not deleted either', async () => {
	const rd = await makeRoom();
	const good = await sealMail(rd.mailKey, { n: 'Guest', t: 'door code?', ts: Date.now() });
	const otherKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
	const bad = await sealMail(otherKey, { n: 'X', t: 'wrong key', ts: Date.now() });
	await room.receiveOfflineMessages(rd, [{ i: 'n1', m: good, t: 1 }, { i: 'n2', m: bad, t: 2 }, { i: 'n3', m: 'garbage', t: 3 }]);
	assert.equal(rd.deleted.length, 0, 'receiving never deletes');
	const texts = rd.messages.filter((m) => m.type === 'other').map((m) => m.text);
	assert.deepEqual(texts, ['door code?']);
	// a reconnect re-delivers the same list: no duplicate lines
	await room.receiveOfflineMessages(rd, [{ i: 'n1', m: good, t: 1 }]);
	assert.equal(rd.messages.filter((m) => m.type === 'other').length, 1);
});

await test('source: the old read-then-delete path is gone', () => {
	const w = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
	const c = readFileSync(new URL('../client/js/room.js', import.meta.url), 'utf8');
	const n = readFileSync(new URL('../client/js/NodeCrypt.js', import.meta.url), 'utf8');
	assert.ok(!/handleMailboxAck|ackMailbox/.test(w + c + n));
	assert.match(w, /if \(!client \|\| !client\.channel \|\| !client\.isOwner\) return;/);
	assert.match(w, /if \(!client\.isOwner\) return this\.mailboxReply\(client, d, false, 'forbidden'/);
});

await test('copy: no visitor-facing text still promises "deleted once read"', () => {
	const i = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	const r = readFileSync(new URL('../client/js/room.js', import.meta.url), 'utf8');
	assert.ok(!/deleted once|once read|读完即删|读取后即删|被读取后即删|borrada?s? al leer|borrados al leerlos|supprimée? une fois lue|supprimés après lecture|nach dem Lesen gelöscht/i.test(i + r));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.23 mailbox');
