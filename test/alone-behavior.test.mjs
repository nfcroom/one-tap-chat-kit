// Behavioural regression test for "alone" in offline messages (4.3.19).
// Drives the real room.js state machine through two people entering and one
// leaving, then takes the composer's actual branch (main.js: if (rd.alone)).
// Structural regex checks cannot catch this class of regression.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class El {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.style = {};
		this.className = '';
		this._text = '';
		this.value = '';
		this.attrs = {};
		this.hidden = false;
		this.disabled = false;
	}
	set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
	get textContent() { return this._text; }
	set innerHTML(v) { this._text = String(v); this.children = []; }
	get innerHTML() { return this._text; }
	appendChild(c) { this.children.push(c); return c; }
	remove() {}
	querySelector() { return null; }
	querySelectorAll() { return []; }
	closest() { return null; }
	select() {}
	setAttribute(k, v) { this.attrs[k] = v; }
	getAttribute(k) { return this.attrs[k] || null; }
	classList = { add() {}, remove() {}, contains() { return false; }, toggle() {} };
	addEventListener() {}
	removeEventListener() {}
}

const head = new El('head');
const body = new El('body');
globalThis.document = {
	head, body,
	createElement: tag => new El(tag),
	getElementById: () => null,
	querySelector: () => null,
	querySelectorAll: () => [],
	addEventListener() {}
};
globalThis.window = {
	location: { origin: 'https://buyer-a.workers.dev', pathname: '/', hash: '' },
	isSecureContext: true,
	addEventListener() {},
	removeEventListener() {}
};
globalThis.window.self = globalThis.window;
globalThis.window.top = globalThis.window;
Object.defineProperty(globalThis, 'navigator', {
	configurable: true,
	value: { clipboard: { writeText: async () => {} } }
});
const store = {};
globalThis.localStorage = {
	getItem: k => (k in store ? store[k] : null),
	setItem: (k, v) => { store[k] = String(v); },
	removeItem: k => { delete store[k]; }
};

const room = await import('../client/js/room.js');
const { getNewRoomData, roomsData, handleClientList, handleClientSecured, leaveOfflineMessage } = room;

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

async function makeRoom() {
	roomsData.length = 0;
	const rd = getNewRoomData();
	rd.roomName = 'FrontDesk';
	rd.myUserName = 'Owner';
	rd.aloneHinted = true;             // skip the 2.5 s hint timer
	rd.mailAllowed = true;
	rd.mailKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
	rd.mailed = [];
	rd.liveSent = [];
	rd.chat = {
		putMailbox: async (blob, id) => { rd.mailed.push({ blob, id }); },
		sendChannelMessage: (type, text) => { rd.liveSent.push(text); return true; }
	};
	roomsData.push(rd);
	return rd;
}

// The composer's real routing rule (main.js). Keep in sync with main.js; the
// assertion below also verifies main.js still uses this exact condition.
function composerSend(rd, text) {
	if (rd.alone) {
		const left = leaveOfflineMessage(rd, text);
		if (!left.ok) throw new Error('offline message refused: ' + left.msg);
		return 'offline';
	}
	if (rd.chat.sendChannelMessage('text', text) !== true) throw new Error('live send failed');
	return 'live';
}

console.log('\nAlone state and offline message routing');

await test('main.js still routes on rd.alone to leaveOfflineMessage', () => {
	const src = readFileSync(new URL('../client/js/main.js', import.meta.url), 'utf8');
	assert.match(src, /if \(rd\.alone\)\s*\{\s*\/\/ Nobody else is here[\s\S]{0,160}leaveOfflineMessage\(rd, text\)/);
});

await test('last peer leaves -> alone becomes true -> message is left offline, not sent live', async () => {
	const rd = await makeRoom();
	const SELF = 'self-owner';
	const PEER = 'peer-visitor';

	// 1. Owner enters an empty room. Server's list contains peers only.
	handleClientList(0, [], SELF);
	assert.equal(rd.alone, true, 'empty room is alone');
	assert.equal(rd.userList.length, 1, 'userList includes ourselves');

	// 2. A visitor enters.
	handleClientSecured(0, { clientId: PEER, userName: 'Visitor' });
	handleClientList(0, [{ clientId: PEER, userName: 'Visitor' }], SELF);
	assert.equal(rd.alone, false, 'room with a peer is not alone');
	assert.equal(composerSend(rd, 'While visitor is here'), 'live');
	assert.equal(rd.liveSent.length, 1);

	// 3. The visitor leaves. Server sends the peer list again (now empty).
	handleClientList(0, [], SELF);
	assert.equal(rd.alone, true, 'alone must be restored when the last peer leaves');
	assert.equal(rd.userList.length, 1, 'only ourselves remain in userList');

	// 4. Owner replies after the visitor left: must be stored as an offline message.
	assert.equal(composerSend(rd, 'Come back soon'), 'offline');
	await new Promise(resolve => setTimeout(resolve, 20));
	assert.equal(rd.mailed.length, 1, 'message was handed to putMailbox');
	assert.equal(rd.liveSent.length, 1, 'no silent live send into an empty room');
});

await test('peer leaving directly via handleClientLeft also restores alone', async () => {
	const rd = await makeRoom();
	const SELF = 'self-owner';
	const PEER = 'peer-visitor';
	handleClientList(0, [{ clientId: PEER, userName: 'Visitor' }], SELF);
	assert.equal(rd.alone, false);
	const { handleClientLeft } = room;
	handleClientLeft(0, PEER);
	assert.equal(rd.alone, true);
	assert.equal(composerSend(rd, 'After direct left'), 'offline');
});

await test('peers entering and leaving never emit a join/left message about ourselves', async () => {
	const rd = await makeRoom();
	const SELF = 'self-owner';
	const PEER1 = 'peer-one';
	const PEER2 = 'peer-two';

	handleClientList(0, [], SELF);
	handleClientSecured(0, { clientId: SELF, username: 'Owner' });
	handleClientList(0, [{ clientId: PEER1, userName: 'Alice' }], SELF);
	handleClientSecured(0, { clientId: PEER1, userName: 'Alice' });
	handleClientList(0, [{ clientId: PEER1, userName: 'Alice' }, { clientId: PEER2, userName: 'Bob' }], SELF);
	handleClientSecured(0, { clientId: PEER2, userName: 'Bob' });
	handleClientList(0, [{ clientId: PEER2, userName: 'Bob' }], SELF);
	room.handleClientLeft(0, PEER1);
	handleClientList(0, [], SELF);
	room.handleClientLeft(0, SELF);

	const sys = rd.messages.filter(m => m.type === 'system').map(m => m.text);
	assert.ok(sys.some(m => /Alice/.test(m)), 'peer join/left messages still shown');
	assert.ok(!sys.some(m => /Owner|self-owner/.test(m)),
		'no system message about ourselves: ' + JSON.stringify(sys));
	assert.equal(rd.alone, true, 'still alone after peers left');
});

await test('our own rename does not clear alone or announce a new joiner', async () => {
	const rd = await makeRoom();
	const SELF = 'self-owner';
	handleClientList(0, [], SELF);
	assert.equal(rd.alone, true);
	handleClientSecured(0, { clientId: SELF, username: 'Owner', renamed: true });
	assert.equal(rd.alone, true, 'self rename must not clear alone');
	const sys = rd.messages.filter(m => m.type === 'system').map(m => m.text);
	assert.ok(!sys.some(m => /Owner|joined the conversation|left the conversation/.test(m)),
		'no self join/left announcement: ' + JSON.stringify(sys));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
