// 4.3.25 — third gate of plan V1.5: the doorbell tag policy.
//  N-10 in a doorbell tag a visitor cannot learn that another visitor exists, nor
//       reach one — decided by the Worker, not by the page
//  N-11 a tag without a policy field is shared, exactly as before
//  plus: the owner picks the reply target by connection id; a message sent as the
//  owner drops offline is not lost; the mailbox rule follows "owner online".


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
const { tagRoomName } = await import('../worker/config.js');
const { sha256Hex } = await import('../worker/utils.js');

console.log('\nv4.3.25 doorbell policy');

const admin = (r, method, path, body) => r.handleAdmin(
	new Request('https://n.test' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
	new URL('https://n.test' + path), method, path);
const tagOf = async (r, id) => r.state.storage.get('tag:' + id);

// A channel with one owner and two visitors, each with its own shared key so the
// test reads exactly what each connection was sent.
const KEYS = { o1: new Uint8Array(32).fill(1), v1: new Uint8Array(32).fill(2), v2: new Uint8Array(32).fill(3), o2: new Uint8Array(32).fill(4) };
function conn(r, id, { owner = false, policy = 'doorbell', tagId = 'DOOR0001', channel = 'room1' } = {}) {
	const sent = [];
	const c = { connection: { readyState: 1, send: (m) => sent.push(m) }, shared: KEYS[id], channel, isOwner: owner, policy, tagId, tagVersion: 1, deviceId: '' };
	r.clients[id] = c;
	(r.channels[channel] = r.channels[channel] || []).push(id);
	return { c, sent, msgs: () => sent.map((w) => decryptMessage(w, KEYS[id])).filter(Boolean) };
}
async function lists(r, channel, ids) { r.broadcastMemberList(channel); await tick(15); }
const lastList = (h) => h.msgs().filter((m) => m.a === 'l').at(-1);
async function withDoorTag(r, policy) { await r.state.storage.put('tag:DOOR0001', { id: 'DOOR0001', mode: 'fixed', enabled: true, version: 1, label: 'Door', ...(policy ? { policy } : {}) }); }

await test('N-10: in a doorbell room a visitor is told about the owner only; the owner sees everyone', async () => {
	const r = mk(); await withDoorTag(r, 'doorbell');
	const o = conn(r, 'o1', { owner: true }); const a = conn(r, 'v1'); const b = conn(r, 'v2');
	await lists(r, 'room1');
	assert.deepEqual(lastList(a).p, ['o1'], 'visitor 1 learns only the owner');
	assert.deepEqual(lastList(b).p, ['o1']);
	assert.deepEqual(lastList(o).p.sort(), ['v1', 'v2']);
	assert.equal(lastList(a).tg.policy, 'doorbell', 'the join answer carries the policy');
	assert.ok(!JSON.stringify(a.msgs()).includes('v2') && !JSON.stringify(b.msgs()).includes('v1'), 'no visitor id appears anywhere in another visitor\'s traffic');
});

await test('N-10: with no owner online a doorbell visitor sees an empty room, even with other visitors present', async () => {
	const r = mk(); await withDoorTag(r, 'doorbell');
	const a = conn(r, 'v1'); const b = conn(r, 'v2');
	await lists(r, 'room1');
	assert.deepEqual(lastList(a).p, []); assert.deepEqual(lastList(b).p, []);
});

await test('N-10: a visitor cannot send a key exchange or a message to another visitor, even knowing the id', async () => {
	const r = mk(); await withDoorTag(r, 'doorbell');
	const o = conn(r, 'o1', { owner: true }); const a = conn(r, 'v1'); const b = conn(r, 'v2');
	r.handleClientMessage('v1', { a: 'c', p: 'secret-key-exchange', c: 'v2' });
	r.handleChannelMessage('v1', { a: 'w', p: { v2: 'hello stranger', o1: 'hello owner' } });
	assert.equal(b.sent.length, 0, 'visitor 2 receives nothing from visitor 1');
	const got = o.msgs();
	assert.equal(got.length, 1); assert.equal(got[0].p, 'hello owner'); assert.equal(got[0].c, 'v1');
	// the owner can still answer one visitor and only that visitor
	r.handleClientMessage('o1', { a: 'c', p: 'reply-for-v1', c: 'v1' });
	assert.equal(a.msgs().at(-1).p, 'reply-for-v1');
	assert.equal(b.sent.length, 0, 'visitor 2 never sees the reply meant for visitor 1');
});

await test('shared rooms are unchanged: everyone sees and reaches everyone', async () => {
	const r = mk(); await withDoorTag(r, 'shared');
	const o = conn(r, 'o1', { owner: true, policy: 'shared' }); const a = conn(r, 'v1', { policy: 'shared' }); const b = conn(r, 'v2', { policy: 'shared' });
	await lists(r, 'room1');
	assert.deepEqual(lastList(a).p.sort(), ['o1', 'v2']);
	r.handleChannelMessage('v1', { a: 'w', p: { v2: 'hi', o1: 'hi' } });
	assert.equal(b.msgs().at(-1).p, 'hi');
});

await test('N-11: a tag with no policy field is shared; a tag created without one is a doorbell; both can be changed', async () => {
	const r = mk();
	await r.state.storage.put('tag:OLDTAG01', { id: 'OLDTAG01', mode: 'daily', enabled: true, version: 1, rotationHours: 24, validDays: 1 });
	const old = await admin(r, 'PUT', '/api/admin/tag/OLDTAG01', { label: 'kept' });
	assert.equal((await old.json()).tag.policy, 'shared', 'a legacy tag reads as shared');
	assert.equal((await tagOf(r, 'OLDTAG01')).policy, undefined, 'editing something else does not write a policy');
	const made = await admin(r, 'POST', '/api/admin/tag', { id: 'NEWTAG01', label: 'x' });
	assert.equal((await made.json()).tag.policy, 'doorbell');
	assert.equal((await tagOf(r, 'NEWTAG01')).policy, 'doorbell');
	const forced = await admin(r, 'POST', '/api/admin/tag', { id: 'NEWTAG02', policy: 'shared' });
	assert.equal((await forced.json()).tag.policy, 'shared', 'the owner may choose shared for a new tag');
	const junk = await admin(r, 'PUT', '/api/admin/tag/NEWTAG01', { policy: 'everyone' });
	assert.equal((await junk.json()).tag.policy, 'doorbell', 'an unknown value is ignored');
	const flip = await admin(r, 'PUT', '/api/admin/tag/OLDTAG01', { policy: 'doorbell' });
	assert.equal((await flip.json()).tag.policy, 'doorbell');
});

await test('a policy change reaches people already connected: moving a tag to doorbell hides visitors at once', async () => {
	const r = mk(); await withDoorTag(r, undefined);
	const o = conn(r, 'o1', { owner: true, policy: 'shared' }); const a = conn(r, 'v1', { policy: 'shared' }); const b = conn(r, 'v2', { policy: 'shared' });
	await lists(r, 'room1');
	assert.deepEqual(lastList(a).p.sort(), ['o1', 'v2']);
	await admin(r, 'PUT', '/api/admin/tag/DOOR0001', { policy: 'doorbell' });
	await tick(20);
	assert.equal(r.clients.v1.policy, 'doorbell');
	assert.deepEqual(lastList(a).p, ['o1'], 'visitor 1 no longer sees visitor 2');
	r.handleChannelMessage('v1', { a: 'w', p: { v2: 'after the switch' } });
	assert.ok(!b.msgs().some((m) => m.p === 'after the switch'));
});

await test('the join sets the connection\'s policy from the tag (join path, not only the harness)', async () => {
	const r = mk();
	r.denyJoin = () => {};
	await r.state.storage.put('tag:DOORJOIN1', { id: 'DOORJOIN1', mode: 'fixed', enabled: true, version: 1, label: 'j', policy: 'doorbell' });
	await r.state.storage.put('tag:OLDJOIN01', { id: 'OLDJOIN01', mode: 'fixed', enabled: true, version: 1, label: 'o' });
	const joinAs = async (tagId, cid) => {
		r.clients[cid] = { connection: { send() {}, close() {} }, ip: '1.1.1.1', channel: null, shared: KEYS.v1 };
		const hash = sha256Hex(tagRoomName(tagId, null, 1));
		try { await r.handleJoinChannel(cid, JSON.parse(JSON.stringify({ a: 'j', p: hash, t: tagId, v: 1 }))); } catch (e) { /* later steps need a real socket */ }
		return r.clients[cid] && r.clients[cid].policy;
	};
	assert.equal(await joinAs('DOORJOIN1', 'j1'), 'doorbell');
	assert.equal(await joinAs('OLDJOIN01', 'j2'), 'shared');
});

await test('receipt: a doorbell visitor\'s text gets "delivered" while the owner is there and "absent" when the owner is gone', async () => {
	const r = mk(); await withDoorTag(r, 'doorbell');
	const o = conn(r, 'o1', { owner: true }); const a = conn(r, 'v1'); const b = conn(r, 'v2');
	r.handleChannelMessage('v1', { a: 'w', p: { o1: 'ct', v2: 'ct2' }, i: 'm-1' });
	let q = a.msgs().filter((m) => m.a === 'q').at(-1);
	assert.equal(q.ok, true); assert.equal(q.k, 'msg'); assert.equal(q.r, 'm-1');
	// the owner leaves, the visitor's list was stale and still names him
	delete r.clients.o1;
	r.handleChannelMessage('v1', { a: 'w', p: { o1: 'ct', v2: 'ct2' }, i: 'm-2' });
	q = a.msgs().filter((m) => m.a === 'q').at(-1);
	assert.equal(q.ok, false); assert.equal(q.e, 'absent'); assert.equal(q.r, 'm-2');
	assert.equal(b.sent.length, 0);
	// no request id -> no receipt (handshake traffic); an owner or a shared visitor never gets one
	const before = a.sent.length;
	r.handleChannelMessage('v1', { a: 'w', p: { v2: 'x' } });
	assert.equal(a.sent.length, before);
});

await test('mailbox rule: doorbell stores when the owner is offline even if another visitor is present; refuses when the owner is online; shared keeps "someone else is here"', async () => {
	const r = mk(); await withDoorTag(r, 'doorbell');
	const a = conn(r, 'v1'); const b = conn(r, 'v2');
	await r.handleMailboxPut('v1', { a: 'p', m: 'note-1', i: 'r1' });
	assert.equal(a.msgs().filter((m) => m.a === 'q').at(-1).ok, true, 'owner offline: stored');
	const o = conn(r, 'o1', { owner: true });
	await r.handleMailboxPut('v1', { a: 'p', m: 'note-2', i: 'r2' });
	assert.equal(a.msgs().filter((m) => m.a === 'q').at(-1).e, 'online', 'owner online: say it live');
	const r2 = mk(); await withDoorTag(r2, 'shared');
	const s1 = conn(r2, 'v1', { policy: 'shared', channel: 'roomS' }); const s2 = conn(r2, 'v2', { policy: 'shared', channel: 'roomS' });
	await r2.handleMailboxPut('v1', { a: 'p', m: 'note-3', i: 'r3' });
	assert.equal(s1.msgs().filter((m) => m.a === 'q').at(-1).e, 'online', 'shared: unchanged');
});

// ---- client -----------------------------------------------------------------------
function doorRoom({ owner, visitors = [], policy = 'doorbell' }) {
	const rd = room.getNewRoomData();
	rd.roomName = 'Door'; rd.myUserName = owner ? 'Owner' : 'Visitor'; rd.policy = policy; rd.isOwner = owner; rd.myId = 'me';
	rd.userList = [{ clientId: 'me', username: rd.myUserName }, ...visitors.map((v) => ({ clientId: v, username: 'Guest_' + v }))];
	return rd;
}

await test('owner side: one visitor is auto-selected; two means no default and no broadcast; a manual pick sticks', () => {
	const rd = doorRoom({ owner: true, visitors: ['a'] });
	room.syncDoorbellTarget(rd);
	assert.equal(rd.privateChatTargetId, 'a'); assert.equal(rd.privateChatTargetName, 'Guest_a');
	assert.equal(room.doorbellNeedsTarget(rd), false);
	rd.userList.push({ clientId: 'b', username: 'Guest_b' });
	room.syncDoorbellTarget(rd);
	assert.equal(rd.privateChatTargetId, null, 'with two visitors the automatic choice is withdrawn');
	assert.equal(room.doorbellNeedsTarget(rd), true, 'a public send is refused');
	rd.privateChatTargetId = 'b'; rd.privateChatTargetName = 'Guest_b'; rd.targetAuto = false;     // owner taps a name
	room.syncDoorbellTarget(rd);
	assert.equal(rd.privateChatTargetId, 'b');
	assert.equal(room.doorbellNeedsTarget(rd), false);
	rd.userList = rd.userList.filter((u) => u.clientId !== 'b');                                    // that visitor leaves
	room.syncDoorbellTarget(rd);
	assert.equal(rd.privateChatTargetId, 'a', 'one visitor left: selected again');
});

await test('owner side: shared rooms and visitors are never affected by the target logic', () => {
	const sh = doorRoom({ owner: true, visitors: ['a', 'b'], policy: 'shared' });
	room.syncDoorbellTarget(sh);
	assert.ok(!sh.privateChatTargetId, 'a shared room never gets an automatic target');
	assert.equal(room.doorbellNeedsTarget(sh), false);
	const v = doorRoom({ owner: false, visitors: ['o'] });
	room.syncDoorbellTarget(v);
	assert.equal(room.doorbellNeedsTarget(v), false);
});

await test('owner side, real event order: visitors finishing the handshake or leaving move the target (the bug a browser run found)', () => {
	const rd = doorRoom({ owner: true, visitors: [] });
	room.roomsData.push(rd);
	const idx = room.roomsData.length - 1;
	try {
		room.handleClientSecured(idx, { clientId: 'a', username: 'Guest_a', userName: 'Guest_a' });
		assert.equal(rd.privateChatTargetId, 'a', 'first visitor: replies go to them');
		room.handleClientSecured(idx, { clientId: 'b', username: 'Guest_b', userName: 'Guest_b' });
		assert.equal(rd.privateChatTargetId, null, 'second visitor arrives: the automatic choice is withdrawn');
		assert.equal(room.doorbellNeedsTarget(rd), true, 'and a public send is refused');
		room.handleClientLeft(idx, 'b');
		assert.equal(rd.privateChatTargetId, 'a', 'one visitor left: selected again');
		room.handleClientLeft(idx, 'a');
		assert.equal(rd.privateChatTargetId, null);
		assert.equal(room.doorbellNeedsTarget(rd), false, 'nobody here: nothing to choose');
	} finally { room.roomsData.splice(idx, 1); }
});

await test('visitor side: "absent" leaves the same text as a note; "delivered" does nothing', async () => {
	const rd = await makeRoom();
	rd.policy = 'doorbell'; rd.isOwner = false; rd.myUserName = 'Visitor'; rd.aloneHinted = true;
	room.trackDoorbellText(rd, 'm-ok', 'delivered text');
	room.handleMailboxReply(rd, { a: 'q', ok: true, r: 'm-ok', k: 'msg' });
	await tick(20);
	assert.equal(rd.sent.length, 0, 'delivered: no note');
	room.trackDoorbellText(rd, 'm-gone', 'please call me');
	room.handleMailboxReply(rd, { a: 'q', ok: false, e: 'absent', r: 'm-gone', k: 'msg' });
	await tick(30);
	assert.equal(rd.sent.length, 1, 'absent: one note sealed with the room mail key');
	const sealed = await (await import('../client/js/util.roomkeys.js')).openMail(rd.mailKey, rd.sent[0].blob);
	assert.equal(sealed.t, 'please call me');
	room.handleMailboxReply(rd, { a: 'q', ok: false, e: 'absent', r: 'm-gone', k: 'msg' });
	await tick(20);
	assert.equal(rd.sent.length, 1, 'a repeated receipt does not leave a second note');
	room.handleMailboxReply(rd, { a: 'q', ok: false, e: 'absent', r: 'unknown', k: 'msg' });
	await tick(10);
	assert.equal(rd.sent.length, 1);
});

await test('source: the routing checks exist where members are listed and messages relayed; strings in five languages', () => {
	const w = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
	assert.match(w, /p: live\.filter\(\(value\) => value !== member && this\.canSee\(client, this\.clients\[value\]\)\)/);
	assert.match(w, /this\.isClientInChannel\(targetClient, channel\) && this\.canReach\(this\.clients\[clientId\], targetClient\)/);
	assert.match(w, /this\.isClientInChannel\(targetClient, channel\) && this\.canReach\(sender, targetClient\)/);
	const i = readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
	for (const k of ['system.doorbell_note', 'system.doorbell_pick', 'system.doorbell_rerouted', 'ui.reply_to', 'admin.tag_policy_label', 'admin.policy_doorbell', 'admin.policy_shared', 'admin.desc_doorbell', 'admin.desc_shared']) assert.equal(i.split("'" + k + "'").length - 1, 5, k);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.25 doorbell policy');
