// Drives the real ChatRoom class against in-memory storage, so routing, caps
// and thread enforcement are exercised as shipped rather than re-implemented
// in the test.

import assert from 'node:assert/strict';
import { ChatRoom } from '../worker/index.js';

function makeStorage() {
	const map = new Map();
	return {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { if ([].concat(k).length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + [].concat(k).length + ')'); for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) {
			const out = new Map();
			for (const [k, v] of map) if (k.startsWith(prefix)) out.set(k, v);
			return out;
		},
		async getAlarm() { return null; },
		async setAlarm() {}
	};
}

function room() {
	const storage = makeStorage();
	const state = { storage, blockConcurrencyWhile: fn => fn() };
	return { room: new ChatRoom(state, {}), storage };
}

function post(r, body, headers = {}) {
	return r.handleFlowPost(new Request('https://bar.test/api/flow', {
		method: 'POST',
		headers,
		body: JSON.stringify(body)
	}));
}

function get(r, tag, dh) {
	return r.handleFlowGet(new URL('https://bar.test/api/flow?tag=' + tag + '&dh=' + dh));
}

async function json(res) { return res.json(); }

let passed = 0;
let failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.message ? e.message : e)); }
}

async function seed(storage) {
	for (const id of ['taguittest01', 'taguittest02', 'taguittest03']) {
		await storage.put('tag:' + id, { id, enabled: true });
	}
}

console.log('\nFlow worker (bottles between tables)');

await test('a bottle lands on another table, never its own', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const res = await post(r, { from: 'taguittest01', c: 'CIPHERTEXT', dh: 'DEVICEAAAA01', r: 1 });
	const data = await json(res);
	assert.equal(res.status, 200, JSON.stringify(data));
	assert.notEqual(data.to, 'taguittest01');
	assert.ok(['taguittest02', 'taguittest03'].includes(data.to));
	const mine = await json(await get(r, 'taguittest01', 'DEVICEAAAA01'));
	assert.equal(mine.bottles.length, 0, 'the thrower never sees their own bottle');
});

await test('an explicit target receives the bottle', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const res = await post(r, {
		from: 'taguittest01', to: 'taguittest02', c: 'CIPHERTEXT', dh: 'DEVICEAAAA01', r: 1
	});
	const data = await json(res);
	assert.equal(res.status, 200);
	assert.equal(data.to, 'taguittest02');
	const box = await json(await get(r, 'taguittest02', 'DEVICEBBBB02'));
	assert.equal(box.bottles.length, 1);
	assert.equal(box.bottles[0].c, 'CIPHERTEXT');
	assert.equal(box.bottles[0].from, 'taguittest01');
});

await test('an unregistered table cannot be used as a source', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const res = await post(r, { from: 'notregistered', c: 'X', dh: 'DEVICEAAAA01' });
	assert.equal(res.status, 404);
});

await test('oversized cipher and malformed device hash are refused', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	assert.equal((await post(r, {
		from: 'taguittest01', c: 'X'.repeat(5000), dh: 'DEVICEAAAA01'
	})).status, 400);
	assert.equal((await post(r, {
		from: 'taguittest01', c: 'X', dh: 'short'
	})).status, 400);
});

await test('one device gets at most three throws a day', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const codes = [];
	for (let i = 0; i < 4; i++) {
		const res = await post(r, {
			from: 'taguittest01', to: i % 2 ? 'taguittest02' : 'taguittest03',
			c: 'X' + i, dh: 'DEVICEAAAA01'
		});
		codes.push(res.status);
	}
	assert.deepEqual(codes, [200, 200, 200, 429]);
});

await test('rotating the device hash does not defeat the per-IP ceiling', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const headers = { 'x-node-ip': '198.51.100.7' };
	const pairs = [
		['taguittest01', 'taguittest02'],
		['taguittest02', 'taguittest03'],
		['taguittest03', 'taguittest01']
	];
	for (let i = 0; i < 24; i++) {
		for (const key of [...storage.map.keys()]) {
			if (key.startsWith('flowthread:')) storage.map.delete(key);
		}
		const [from, to] = pairs[i % pairs.length];
		const out = await post(r, {
			from, to, c: 'X' + i, dh: 'DEVICE' + String(i).padStart(4, '0')
		}, headers);
		assert.equal(out.status, 200, 'throw ' + i + ' should pass: ' + JSON.stringify(await out.json()));
	}
	const overLimit = await post(r, {
		from: 'taguittest01', to: 'taguittest02', c: 'X7', dh: 'DEVICE0007'
	}, headers);
	assert.equal(overLimit.status, 429, 'the sixth throw already used the IP budget');
});

await test('a thread is capped at three messages on the server', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const r1 = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'X1', dh: 'DEVICE0001', r: 1 });
	const d1 = await r1.json();
	const r2 = await post(r, { from: 'taguittest02', to: 'taguittest01', c: 'X2', dh: 'DEVICE0002', r: 2, tid: d1.tid });
	const r3 = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'X3', dh: 'DEVICE0003', r: 3, tid: d1.tid });
	const r4 = await post(r, { from: 'taguittest02', to: 'taguittest01', c: 'X4', dh: 'DEVICE0004', r: 3, tid: d1.tid });
	assert.equal(r1.status, 200);
	assert.equal(r2.status, 200);
	assert.equal(r3.status, 200);
	assert.equal(r4.status, 403);
	assert.equal((await r4.json()).error, 'round_full');
});

await test('a reply cannot be invented out of an empty thread', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const out = await post(r, {
		from: 'taguittest02', to: 'taguittest01', c: 'FORGED_REPLY',
		dh: 'DEVICEAAAA01', r: 3, tid: '00000000000000-none'
	});
	assert.equal(out.status, 400);
	assert.equal((await out.json()).error, 'no_thread');
});

await test('a real three-message exchange is accepted end to end', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const a = await post(r, {
		from: 'taguittest01', to: 'taguittest02', c: 'A1', dh: 'DEVICEAAAA01', r: 1
	});
	const da = await a.json();
	const b = await post(r, {
		from: 'taguittest02', to: 'taguittest01', c: 'B2', dh: 'DEVICEBBBB02', r: 2, tid: da.tid
	});
	const c = await post(r, {
		from: 'taguittest01', to: 'taguittest02', c: 'A3', dh: 'DEVICEAAAA01', r: 3, tid: da.tid
	});
	assert.equal(a.status, 200);
	assert.equal(b.status, 200);
	assert.equal(c.status, 200);
});

await test('multiple independent round=1 bottles between the same pair do not break round=2 replies', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const a1 = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M1', dh: 'DEVICEAAAA01', r: 1 });
	const a2 = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M2', dh: 'DEVICEAAAA01', r: 1 });
	const d1 = await a1.json();
	const d2 = await a2.json();
	assert.equal(a1.status, 200);
	assert.equal(a2.status, 200);
	assert.notEqual(d1.tid, d2.tid);
	const rep1 = await post(r, { from: 'taguittest02', to: 'taguittest01', c: 'R1', dh: 'DEVICEBBBB02', r: 2, tid: d1.tid });
	const rep2 = await post(r, { from: 'taguittest02', to: 'taguittest01', c: 'R2', dh: 'DEVICEBBBB02', r: 2, tid: d2.tid });
	assert.equal(rep1.status, 200);
	assert.equal(rep2.status, 200);
});

await test('jumping rounds (1 -> 3) and same-table replies are rejected', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	const r1 = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M1', dh: 'DEVICEAAAA01', r: 1 });
	assert.equal(r1.status, 200);
	const d1 = await r1.json();
	const jump = await post(r, { from: 'taguittest02', to: 'taguittest01', c: 'M3', dh: 'DEVICEBBBB02', r: 3, tid: d1.tid });
	assert.equal(jump.status, 400);
	assert.equal((await jump.json()).error, 'bad_round');
	const sameDir = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M2', dh: 'DEVICEAAAA01', r: 2, tid: d1.tid });
	assert.equal(sameDir.status, 403);
	assert.equal((await sameDir.json()).error, 'bad_direction');
});

await test('paused tag is rejected on both GET and POST', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	await storage.put('pause:taguittest01', { until: Date.now() + 60000 });
	const g = await get(r, 'taguittest01', 'DEVICEAAAA01');
	assert.equal(g.status, 403);
	const p = await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M1', dh: 'DEVICEAAAA01', r: 1 });
	assert.equal(p.status, 403);
});

await test('raw IP is never stored as flowipl key', async () => {
	const { room: r, storage } = room();
	await seed(storage);
	await post(r, { from: 'taguittest01', to: 'taguittest02', c: 'M1', dh: 'DEVICEAAAA01', r: 1 }, { 'x-node-ip': '203.0.113.42' });
	const keys = [...storage.map.keys()].filter(k => k.startsWith('flowipl:'));
	assert.equal(keys.length, 1);
	assert.equal(keys[0].includes('203.0.113.42'), false);
});

console.log('  flow worker: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
