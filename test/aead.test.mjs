// Cross-check util.aead.js against Node's native chacha20-poly1305.
// Node is the reference implementation, so agreeing with it on random inputs
// plus the RFC 8439 §2.8.2 vector is a strong correctness signal.
import { seal, open, toB64, fromB64, randomBytes } from '../client/js/util.aead.js';
import crypto from 'node:crypto';

let pass = 0, fail = 0;
function ok(name, cond, extra) {
	if (cond) { pass++; console.log('  PASS', name); }
	else { fail++; console.log('  FAIL', name, extra || ''); }
}

// ---- 1. RFC 8439 §2.8.2 known-answer test ---------------------------------
console.log('RFC 8439 known-answer vector');
{
	const key = fromB64('M0UCMjBQmD4h1jJ3q9pJ8n5o0L2rT6wY1aB4cD7eF0=');
	// Build the exact RFC key/nonce/plaintext instead of trusting base64 above.
	const rfcKey = Buffer.from(
		'808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f', 'hex');
	const rfcNonce = Buffer.from('070000004041424344454647', 'hex');
	const rfcAad = Buffer.from('50515253c0c1c2c3c4c5c6c7', 'hex');
	const rfcPlain = Buffer.from(
		"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
		'utf8');

	const cipher = crypto.createCipheriv('chacha20-poly1305', rfcKey, rfcNonce, { authTagLength: 16 });
	cipher.setAAD(rfcAad, { plaintextLength: rfcPlain.length });
	const refCt = Buffer.concat([cipher.update(rfcPlain), cipher.final()]);
	const refTag = cipher.getAuthTag();

	console.log('  reference ct[:16] =', refCt.subarray(0, 16).toString('hex'));
	console.log('  reference tag     =', refTag.toString('hex'));

	// Now run our implementation with the same inputs by exposing the internals
	// through a fixed-nonce seal. We cannot inject a nonce through seal(), so
	// re-derive using open() against a wire string we build from the reference.
	const wire = 'v2|' + toB64(new Uint8Array(rfcNonce)) + '|' + toB64(new Uint8Array(refCt)) + '|' + toB64(new Uint8Array(refTag));
	const opened = open(new Uint8Array(rfcKey), wire, new Uint8Array(rfcAad));
	ok('open() decrypts the RFC vector', opened !== null);
	if (opened) {
		ok('plaintext matches', Buffer.from(opened).equals(rfcPlain),
			'\n    got: ' + Buffer.from(opened).toString('utf8').slice(0, 60));
	}
	// Tamper one ciphertext byte: the tag must reject it.
	const bad = new Uint8Array(refCt); bad[0] ^= 1;
	const badWire = 'v2|' + toB64(new Uint8Array(rfcNonce)) + '|' + toB64(bad) + '|' + toB64(new Uint8Array(refTag));
	ok('tampered ciphertext is rejected', open(new Uint8Array(rfcKey), badWire, new Uint8Array(rfcAad)) === null);
	// Tamper the AAD: must also be rejected.
	ok('tampered AAD is rejected', open(new Uint8Array(rfcKey), wire, new Uint8Array(Buffer.from('50515253c0c1c2c3c4c5c6c8', 'hex'))) === null);
	// Wrong key: rejected.
	const wrongKey = new Uint8Array(rfcKey); wrongKey[0] ^= 1;
	ok('wrong key is rejected', open(wrongKey, wire, new Uint8Array(rfcAad)) === null);
	// Missing AAD when AAD was used: rejected.
	ok('dropped AAD is rejected', open(new Uint8Array(rfcKey), wire) === null);
}

// ---- 2. Round-trip against Node on random inputs --------------------------
console.log('\nRound-trip vs Node native (random sizes, with and without AAD)');
for (let i = 0; i < 200; i++) {
	const key = randomBytes(32);
	const len = Math.floor(Math.random() * 5000);
	const plain = randomBytes(len);
	const useAad = Math.random() < 0.5;
	const aad = useAad ? randomBytes(Math.floor(Math.random() * 64)) : new Uint8Array(0);

	const wire = seal(key, plain, aad);
	const back = open(key, wire, aad);
	if (!back || back.length !== plain.length || !Buffer.from(back).equals(Buffer.from(plain))) {
		ok('round-trip #' + i + ' (len=' + len + ', aad=' + useAad + ')', false, wire.slice(0, 60));
		break;
	}

	// Verify our ciphertext is byte-identical to Node's, by decrypting our
	// output with Node using the nonce we emitted.
	const parts = wire.split('|');
	const nonce = Buffer.from(fromB64(parts[1]));
	const ct = Buffer.from(fromB64(parts[2]));
	const tag = Buffer.from(fromB64(parts[3]));
	try {
		const d = crypto.createDecipheriv('chacha20-poly1305', Buffer.from(key), nonce, { authTagLength: 16 });
		if (useAad) d.setAAD(Buffer.from(aad), { plaintextLength: plain.length });
		d.setAuthTag(tag);
		const out = Buffer.concat([d.update(ct), d.final()]);
		if (!out.equals(Buffer.from(plain))) { ok('node decrypts our output #' + i, false); break; }
	} catch (e) {
		ok('node decrypts our output #' + i, false, e.message);
		break;
	}
	if (i === 199) ok('200 random round-trips, Node-verified', true);
}

// ---- 3. Edge cases --------------------------------------------------------
console.log('\nEdge cases');
{
	const key = randomBytes(32);
	ok('empty plaintext round-trips', (() => {
		const w = seal(key, new Uint8Array(0));
		const b = open(key, w);
		return b !== null && b.length === 0;
	})());
	ok('exactly 16-byte plaintext', (() => {
		const p = randomBytes(16);
		return Buffer.from(open(key, seal(key, p))).equals(Buffer.from(p));
	})());
	ok('64-byte plaintext (block boundary)', (() => {
		const p = randomBytes(64);
		return Buffer.from(open(key, seal(key, p))).equals(Buffer.from(p));
	})());
	ok('1MB plaintext', (() => {
		const p = randomBytes(1024 * 1024);
		return Buffer.from(open(key, seal(key, p))).equals(Buffer.from(p));
	})());
	ok('malformed wire returns null', open(key, 'garbage') === null);
	ok('v1 wire returns null', open(key, 'aXY=|aXY=') === null);
	ok('short key throws on seal', (() => { try { seal(randomBytes(16), new Uint8Array(1)); return false; } catch (e) { return true; } })());
	ok('short key returns null on open', open(randomBytes(16), 'v2|AA|AA|AA') === null);
	ok('truncated tag rejected', (() => {
		const w = seal(key, randomBytes(10));
		const p = w.split('|');
		p[3] = p[3].slice(0, 4);
		return open(key, p.join('|')) === null;
	})());
	ok('base64 round-trip is byte-exact', (() => {
		const p = randomBytes(257);
		return Buffer.from(fromB64(toB64(p))).equals(Buffer.from(p));
	})());
	ok('nonces are unique across 1000 seals', (() => {
		const seen = new Set();
		for (let i = 0; i < 1000; i++) seen.add(seal(key, new Uint8Array(1)).split('|')[1]);
		return seen.size === 1000;
	})());
}

console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILURES') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
