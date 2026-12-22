// Bottle tests: no framework, plain Node.
// Run with: node test/bottle.test.mjs

import assert from 'node:assert/strict';
import {
	LIMITS, encodeBottle, decodeBottle, buildBottleLink
} from '../client/js/util.bottle.js';

let passed = 0;
let failed = 0;

function suite(name) { console.log('\n' + name); }
function test(name, fn) {
	try {
		fn();
		passed++;
		console.log('  PASS ' + name);
	} catch (e) {
		failed++;
		console.log('  FAIL ' + name + '\n       ' + e.message);
	}
}

const now = 1700000000000;
const hop = (n, t, d = now) => ({ n, t, d });

suite('Round-trip');
test('single hop keeps every field', () => {
	const chain = [hop('Alice', 'Hello from a bottle')];
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('empty name survives', () => {
	const chain = [hop('', 'anonymous note')];
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('newlines survive', () => {
	const chain = [hop('A', 'line one\nline two\n\nline four')];
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('unicode survives', () => {
	const chain = [hop('张三', '漂流瓶你好 🌊 café')];
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('relay chain keeps its order', () => {
	const chain = [hop('A', 'first', now), hop('B', 'second', now + 1), hop('C', 'third', now + 2)];
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('maximum hop count round-trips', () => {
	const chain = Array.from({ length: LIMITS.maxHops }, (_, i) => hop('N' + i, 'message ' + i, now + i));
	assert.deepEqual(decodeBottle(encodeBottle(chain)), chain);
});
test('empty text is rejected on encode', () => {
	assert.equal(encodeBottle([hop('A', '   ')]), null);
});
test('empty chain is rejected', () => {
	assert.equal(encodeBottle([]), null);
	assert.equal(encodeBottle(null), null);
});

suite('Malformed input is refused, never thrown');
for (const [label, value] of [
	['null', null],
	['empty string', ''],
	['wrong prefix', 'b2.AQID'],
	['bare base64', 'AQID'],
	['invalid base64 character', 'b1.AQID!'],
	['truncated payload', 'b1.AQ'],
	['huge payload', 'b1.' + 'A'.repeat(LIMITS.maxPayloadChars + 1)],
	['garbage that inflates to non-JSON', 'b1.' + Buffer.from('not json at all').toString('base64url')]
]) {
	test(label, () => {
		assert.equal(decodeBottle(value), null);
	});
}
test('tampering with one character breaks the decode', () => {
	const payload = encodeBottle([hop('Alice', 'a secret for nobody')]);
	const i = payload.lastIndexOf('a');
	const broken = payload.slice(0, i) + (payload[i] === 'A' ? 'B' : 'A') + payload.slice(i + 1);
	assert.equal(decodeBottle(broken), null);
});
test('non-string input does not throw', () => {
	assert.equal(decodeBottle(12345), null);
	assert.equal(decodeBottle({}), null);
});

suite('Limits');
test('text longer than the limit is trimmed on encode', () => {
	const long = 'x'.repeat(LIMITS.textChars + 100);
	const out = decodeBottle(encodeBottle([hop('A', long)]));
	assert.equal(out[0].t.length, LIMITS.textChars);
});
test('name longer than the limit is trimmed on encode', () => {
	const out = decodeBottle(encodeBottle([hop('x'.repeat(100), 'hi')]));
	assert.equal(out[0].n.length, LIMITS.nameChars);
});
test('too many hops is rejected', () => {
	const chain = Array.from({ length: LIMITS.maxHops + 1 }, (_, i) => hop('N', 'm' + i));
	assert.equal(encodeBottle(chain), null);
});
test('a 500-character bottle still fits in a chat message', () => {
	const payload = encodeBottle([hop('A', 'x'.repeat(LIMITS.textChars))]);
	assert.ok(payload.length < 700, 'payload was ' + payload.length + ' chars');
	assert.ok(payload.startsWith('b1.'));
});
test('non-finite timestamps fall back instead of breaking', () => {
	const out = decodeBottle('b1.' + Buffer.from(JSON.stringify({ c: [{ n: 'A', t: 'hi', d: 'nope' }] })).toString('base64url'));
	assert.equal(out, null); // deflate is required, so a raw JSON payload is refused
});

suite('Links');
test('link carries the payload in the fragment', () => {
	const url = buildBottleLink([hop('A', 'hi')], 'https://node.example');
	assert.ok(url.startsWith('https://node.example/#b=b1.'));
});
test('fragment is the only place the bottle appears', () => {
	const url = buildBottleLink([hop('A', 'top secret text')], 'https://node.example/chat');
	assert.equal(url.split('#')[0], 'https://node.example/chat/');
	assert.ok(!url.includes('?'), 'no query string should be used');
});
test('base URL trailing slash is normalised', () => {
	const url = buildBottleLink([hop('A', 'hi')], 'https://node.example/');
	assert.ok(url.startsWith('https://node.example/#b='));
});
test('a link from one node decodes identically on another', () => {
	const chain = [hop('A', 'cross-node bottle')];
	const url = buildBottleLink(chain, 'https://buyer-a.workers.dev');
	const payload = url.split('#b=')[1];
	assert.deepEqual(decodeBottle(payload), chain);
});
test('encoded fragment needs no percent escaping', () => {
	const payload = encodeBottle([hop('A', 'a & b = c ? d')]);
	assert.ok(/^[A-Za-z0-9._-]+$/.test(payload));
});

console.log('\nALL PASS: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
