// ChaCha20-Poly1305 AEAD (RFC 8439) — synchronous, dependency-free.
//
// Why this file exists
// --------------------
// The previous build used AES-256-CBC (server channel) and a bare js-chacha20
// stream (client channel). Neither had a message authentication code, so a
// relay could flip ciphertext bits and the recipient would happily decrypt the
// result. The ChaCha20 counter was also built by multiplying four random bytes
// (`counter.reduce((a,b)=>a*b)`), which overflows 32 bits and collapses to 0
// whenever any byte is 0.
//
// This module replaces both with one authenticated cipher:
//   - 32-byte key, 12-byte nonce, 16-byte tag
//   - constant-time tag comparison
//   - no external dependency, no async, so every existing call site stays
//     synchronous (WebCrypto's AES-GCM would have forced an async refactor of
//     the whole message path)
//
// Wire format:  v2|<nonce_b64>|<ciphertext_b64>|<tag_b64>

const TAG_BYTES = 16;
const NONCE_BYTES = 12;

// ---- ChaCha20 core ---------------------------------------------------------

function rotl(v, n) {
	return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function quarter(s, a, b, c, d) {
	s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 16);
	s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 12);
	s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl(s[d] ^ s[a], 8);
	s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl(s[b] ^ s[c], 7);
}

const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

function readU32LE(bytes, off) {
	return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

// Build one 64-byte ChaCha20 block for the given key, nonce and counter.
function chachaBlock(key, nonce, counter) {
	const s = new Uint32Array(16);
	s[0] = SIGMA[0]; s[1] = SIGMA[1]; s[2] = SIGMA[2]; s[3] = SIGMA[3];
	for (let i = 0; i < 8; i++) s[4 + i] = readU32LE(key, i * 4);
	s[12] = counter >>> 0;
	s[13] = readU32LE(nonce, 0);
	s[14] = readU32LE(nonce, 4);
	s[15] = readU32LE(nonce, 8);

	const w = s.slice();
	for (let i = 0; i < 10; i++) {
		quarter(w, 0, 4, 8, 12); quarter(w, 1, 5, 9, 13);
		quarter(w, 2, 6, 10, 14); quarter(w, 3, 7, 11, 15);
		quarter(w, 0, 5, 10, 15); quarter(w, 1, 6, 11, 12);
		quarter(w, 2, 7, 8, 13); quarter(w, 3, 4, 9, 14);
	}

	const out = new Uint8Array(64);
	for (let i = 0; i < 16; i++) {
		const v = (w[i] + s[i]) >>> 0;
		out[i * 4] = v & 0xff;
		out[i * 4 + 1] = (v >>> 8) & 0xff;
		out[i * 4 + 2] = (v >>> 16) & 0xff;
		out[i * 4 + 3] = (v >>> 24) & 0xff;
	}
	return out;
}

// XOR the keystream into `data`. Counter starts at `initialCounter`, so the
// same function serves both the AEAD payload (counter 1) and the Poly1305
// one-time key (counter 0).
function chachaXor(key, nonce, initialCounter, data) {
	const out = new Uint8Array(data.length);
	let counter = initialCounter;
	for (let off = 0; off < data.length; off += 64) {
		const block = chachaBlock(key, nonce, counter);
		const n = Math.min(64, data.length - off);
		for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ block[i];
		counter = (counter + 1) >>> 0;
	}
	return out;
}

// ---- Poly1305 --------------------------------------------------------------
// 130-bit arithmetic on five 26-bit limbs (the poly1305-donna layout).
//
// Two things here are easy to get wrong and both fail silently:
//
// 1. Every 16-byte block is a 130-bit little-endian integer with an implicit
//    high bit. Full blocks get that bit appended (hibit = 1 << 24); a trailing
//    partial block gets a single 0x01 byte plus zeros instead, and no implicit
//    bit.
//
// 2. Each limb product of two 26-bit values is below 2^53 and therefore exact
//    in a double, but the sum of five of them reaches ~2^56, which is NOT
//    exact — and `>>>` would additionally truncate to 32 bits first. So every
//    product is split into a 26-bit low part and a high part, and the two
//    running totals are kept separate. Both stay far below 2^53.

const M26 = 0x3ffffff;
const TWO26 = 67108864;      // 2^26
const TWO13 = 8192;          // 2^13

// Module-level result slots: avoids allocating per block, which matters because
// file transfers MAC hundreds of kilobytes.
let _hi = 0;
let _lo = 0;

// Compute a0*b0 + a1*b1 + a2*b2 + a3*b3 + a4*b4 exactly, as (hi, lo) where the
// true value is hi * 2^26 + lo and both parts are below 2^53.
//
// Precision notes, because three earlier drafts of this file got them wrong
// and each produced tags that looked plausible but never verified:
//   - A single product of two limbs reaches 2^54, already past the 2^53 exact
//     range of a double. Splitting both operands into 13-bit halves keeps each
//     partial product under 2^35.
//   - The combined sum reaches 2^60, so it cannot be returned as one double
//     either. p2 is therefore split again by 2^26 and the result is handed back
//     as two numbers.
//   - `>>>` truncates to 32 bits before shifting, so Math.floor / % are used
//     for anything that can exceed 32 bits.
//
// The result is deliberately returned UNREDUCED: the caller's carry chain has
// to fold the full sums limb by limb, and pre-reducing here drops high bits.
function mulAcc5(a0, a1, a2, a3, a4, b0, b1, b2, b3, b4) {
	let p0 = 0, p1 = 0, p2 = 0;

	let al = a0 % TWO13, ah = Math.floor(a0 / TWO13);
	let bl = b0 % TWO13, bh = Math.floor(b0 / TWO13);
	p2 += ah * bh; p1 += ah * bl + al * bh; p0 += al * bl;

	al = a1 % TWO13; ah = Math.floor(a1 / TWO13);
	bl = b1 % TWO13; bh = Math.floor(b1 / TWO13);
	p2 += ah * bh; p1 += ah * bl + al * bh; p0 += al * bl;

	al = a2 % TWO13; ah = Math.floor(a2 / TWO13);
	bl = b2 % TWO13; bh = Math.floor(b2 / TWO13);
	p2 += ah * bh; p1 += ah * bl + al * bh; p0 += al * bl;

	al = a3 % TWO13; ah = Math.floor(a3 / TWO13);
	bl = b3 % TWO13; bh = Math.floor(b3 / TWO13);
	p2 += ah * bh; p1 += ah * bl + al * bh; p0 += al * bl;

	al = a4 % TWO13; ah = Math.floor(a4 / TWO13);
	bl = b4 % TWO13; bh = Math.floor(b4 / TWO13);
	p2 += ah * bh; p1 += ah * bl + al * bh; p0 += al * bl;

	// value = p2 * 2^26 + p1 * 2^13 + p0, with p2 below 2^35.
	const p2q = Math.floor(p2 / TWO26), p2r = p2 % TWO26;
	// Below 2^53, so this addition is exact.
	const lowTotal = p2r * TWO26 + p1 * TWO13 + p0;
	_lo = lowTotal % TWO26;
	_hi = p2q * TWO26 + Math.floor(lowTotal / TWO26);
}

// One multiply-accumulate-and-reduce round over the accumulator h.
// The sums exceed 32 bits, so Math.floor / % are used instead of >>> / &.
function round(h, r0, r1, r2, r3, r4, s1, s2, s3, s4, b0, b1, b2, b3, hibit) {
	h[0] += b0 & M26;
	h[1] += ((b0 >>> 26) | (b1 << 6)) & M26;
	h[2] += ((b1 >>> 20) | (b2 << 12)) & M26;
	h[3] += ((b2 >>> 14) | (b3 << 18)) & M26;
	h[4] += (b3 >>> 8) | hibit;

	mulAcc5(h[0], h[1], h[2], h[3], h[4], r0, s4, s3, s2, s1);
	const h0 = _hi, l0 = _lo;
	mulAcc5(h[0], h[1], h[2], h[3], h[4], r1, r0, s4, s3, s2);
	const h1 = _hi, l1 = _lo;
	mulAcc5(h[0], h[1], h[2], h[3], h[4], r2, r1, r0, s4, s3);
	const h2 = _hi, l2 = _lo;
	mulAcc5(h[0], h[1], h[2], h[3], h[4], r3, r2, r1, r0, s4);
	const h3 = _hi, l3 = _lo;
	mulAcc5(h[0], h[1], h[2], h[3], h[4], r4, r3, r2, r1, r0);
	const h4 = _hi, l4 = _lo;

	// Each sum is hi * 2^26 + lo, i.e. lo is this limb's 26-bit value and hi is
	// the overflow that belongs to the NEXT limb. Fold hi forward one limb.
	let c = l0; h[0] = c % TWO26;
	c = l1 + h0 + Math.floor(c / TWO26); h[1] = c % TWO26;
	c = l2 + h1 + Math.floor(c / TWO26); h[2] = c % TWO26;
	c = l3 + h2 + Math.floor(c / TWO26); h[3] = c % TWO26;
	c = l4 + h3 + Math.floor(c / TWO26); h[4] = c % TWO26;
	const carry = Math.floor(c / TWO26) + h4;
	h[0] += carry * 5; c = h[0]; h[0] = c % TWO26;
	h[1] += Math.floor(c / TWO26);
}

function poly1305(key, msg) {
	// r is clamped by the masks below, per RFC 8439 §2.5.
	const t0 = readU32LE(key, 0), t1 = readU32LE(key, 4);
	const t2 = readU32LE(key, 8), t3 = readU32LE(key, 12);
	const r0 = t0 & 0x3ffffff;
	const r1 = ((t0 >>> 26) | (t1 << 6)) & 0x3ffff03;
	const r2 = ((t1 >>> 20) | (t2 << 12)) & 0x3ffc0ff;
	const r3 = ((t2 >>> 14) | (t3 << 18)) & 0x3f03fff;
	const r4 = (t3 >>> 8) & 0x00fffff;
	const s1 = r1 * 5, s2 = r2 * 5, s3 = r3 * 5, s4 = r4 * 5;

	const h = [0, 0, 0, 0, 0];
	const fullBlocks = msg.length - (msg.length % 16);

	// Full blocks: append the implicit high bit.
	for (let off = 0; off < fullBlocks; off += 16) {
		round(h, r0, r1, r2, r3, r4, s1, s2, s3, s4,
			readU32LE(msg, off), readU32LE(msg, off + 4),
			readU32LE(msg, off + 8), readU32LE(msg, off + 12), 1 << 24);
	}

	// Trailing partial block: 0x01 then zeros, and no implicit bit.
	if (msg.length !== fullBlocks) {
		const tail = new Uint8Array(16);
		tail.set(msg.subarray(fullBlocks));
		tail[msg.length - fullBlocks] = 1;
		round(h, r0, r1, r2, r3, r4, s1, s2, s3, s4,
			readU32LE(tail, 0), readU32LE(tail, 4),
			readU32LE(tail, 8), readU32LE(tail, 12), 0);
	}

	// Final carry propagation.
	let c = Math.floor(h[1] / TWO26); h[1] %= TWO26;
	h[2] += c; c = Math.floor(h[2] / TWO26); h[2] %= TWO26;
	h[3] += c; c = Math.floor(h[3] / TWO26); h[3] %= TWO26;
	h[4] += c; c = Math.floor(h[4] / TWO26); h[4] %= TWO26;
	h[0] += c * 5; c = Math.floor(h[0] / TWO26); h[0] %= TWO26;
	h[1] += c;

	// Compute h + -p; select it when h >= p. g4 going "negative" means h < p.
	let g0 = h[0] + 5; c = Math.floor(g0 / TWO26); g0 %= TWO26;
	let g1 = h[1] + c; c = Math.floor(g1 / TWO26); g1 %= TWO26;
	let g2 = h[2] + c; c = Math.floor(g2 / TWO26); g2 %= TWO26;
	let g3 = h[3] + c; c = Math.floor(g3 / TWO26); g3 %= TWO26;
	const g4 = h[4] + c - TWO26;

	let mask = (g4 >>> 31) - 1;            // 0 when h < p, all-ones when h >= p
	g0 &= mask; g1 &= mask; g2 &= mask; g3 &= mask;
	const g4m = g4 & mask;
	mask = ~mask;
	h[0] = (h[0] & mask) | g0;
	h[1] = (h[1] & mask) | g1;
	h[2] = (h[2] & mask) | g2;
	h[3] = (h[3] & mask) | g3;
	h[4] = (h[4] & mask) | g4m;

	// Reassemble into four 32-bit words.
	const f0 = ((h[0]) | (h[1] << 26)) >>> 0;
	const f1 = ((h[1] >>> 6) | (h[2] << 20)) >>> 0;
	const f2 = ((h[2] >>> 12) | (h[3] << 14)) >>> 0;
	const f3 = ((h[3] >>> 18) | (h[4] << 8)) >>> 0;

	// Add the second half of the key (s) modulo 2^128. BigInt keeps this exact
	// without hand-rolled carry logic.
	const sum = (BigInt(f0) + BigInt(readU32LE(key, 16)))
		+ ((BigInt(f1) + BigInt(readU32LE(key, 20))) << 32n)
		+ ((BigInt(f2) + BigInt(readU32LE(key, 24))) << 64n)
		+ ((BigInt(f3) + BigInt(readU32LE(key, 28))) << 96n);
	const mod = sum & ((1n << 128n) - 1n);

	const tag = new Uint8Array(TAG_BYTES);
	for (let i = 0; i < TAG_BYTES; i++) tag[i] = Number((mod >> BigInt(8 * i)) & 0xffn);
	return tag;
}

// The MAC input per RFC 8439 §2.8:
//   aad || pad16(aad) || ct || pad16(ct) || len(aad) || len(ct)
// Both lengths are 64-bit little-endian, so the trailer is 16 bytes, not 8.
function macData(aad, ct) {
	const aadPad = (16 - (aad.length % 16)) % 16;
	const ctPad = (16 - (ct.length % 16)) % 16;
	const out = new Uint8Array(aad.length + aadPad + ct.length + ctPad + 16);
	let o = 0;
	out.set(aad, o); o += aad.length + aadPad;
	out.set(ct, o); o += ct.length + ctPad;
	const view = new DataView(out.buffer);
	view.setUint32(o, aad.length >>> 0, true);          // low 32 bits of len(aad)
	view.setUint32(o + 4, 0, true);                     // high 32 bits: always 0 here
	view.setUint32(o + 8, ct.length >>> 0, true);       // low 32 bits of len(ct)
	view.setUint32(o + 12, 0, true);                    // high 32 bits: always 0 here
	return out;
}

function timingSafeEqual(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

// ---- base64 (byte-safe, works in browser and Workers) ----------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toB64(bytes) {
	let s = '';
	for (let i = 0; i < bytes.length; i += 3) {
		const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
		s += B64[b0 >> 2];
		s += B64[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
		s += b1 === undefined ? '=' : B64[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
		s += b2 === undefined ? '=' : B64[b2 & 63];
	}
	return s;
}

export function fromB64(str) {
	const clean = String(str).replace(/[^A-Za-z0-9+/]/g, '');
	const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
	let o = 0, acc = 0, bits = 0;
	for (let i = 0; i < clean.length; i++) {
		acc = (acc << 6) | B64.indexOf(clean[i]);
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (acc >>> bits) & 0xff;
		}
	}
	return out.subarray(0, o);
}

// ---- Public API ------------------------------------------------------------

// ---- Random bytes ----------------------------------------------------------
// getRandomValues caps at 65536 bytes per call, so fill in slices. File
// transfers seal volumes far larger than that.

function fillRandom(target) {
	// No fallback on purpose: if the platform cannot supply secure random bytes,
	// encrypting anyway with a weak generator would be worse than failing.
	if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
		throw new Error('Secure random numbers are not available on this device');
	}
	for (let off = 0; off < target.length; off += 65536) {
		crypto.getRandomValues(target.subarray(off, Math.min(off + 65536, target.length)));
	}
	return target;
}

export function randomNonce() {
	return fillRandom(new Uint8Array(NONCE_BYTES));
}

export function randomBytes(len) {
	return fillRandom(new Uint8Array(len));
}

/**
 * Authenticated encryption.
 * @param {Uint8Array} key   32 bytes
 * @param {Uint8Array} plain plaintext bytes
 * @param {Uint8Array} [aad] optional additional authenticated data
 * @returns {string} v2|<nonce>|<ct>|<tag>
 */
export function seal(key, plain, aad) {
	if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error('aead: key must be 32 bytes');
	const nonce = randomNonce();
	const ct = chachaXor(key, nonce, 1, plain);
	const otk = chachaBlock(key, nonce, 0).subarray(0, 32);
	const tag = poly1305(otk, macData(aad || new Uint8Array(0), ct));
	return 'v2|' + toB64(nonce) + '|' + toB64(ct) + '|' + toB64(tag);
}

/**
 * Authenticated decryption. Returns null when the tag does not verify —
 * callers must treat null as "drop this message", never as an empty object.
 */
export function open(key, wire, aad) {
	try {
		if (!(key instanceof Uint8Array) || key.length !== 32) return null;
		const parts = String(wire).split('|');
		if (parts.length !== 4 || parts[0] !== 'v2') return null;
		const nonce = fromB64(parts[1]);
		const ct = fromB64(parts[2]);
		const tag = fromB64(parts[3]);
		if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) return null;

		const otk = chachaBlock(key, nonce, 0).subarray(0, 32);
		const expected = poly1305(otk, macData(aad || new Uint8Array(0), ct));
		if (!timingSafeEqual(expected, tag)) return null;

		return chachaXor(key, nonce, 1, ct);
	} catch (e) {
		return null;
	}
}

export function isSealed(wire) {
	return typeof wire === 'string' && wire.startsWith('v2|');
}

export const NONCE_LEN = NONCE_BYTES;
export const TAG_LEN = TAG_BYTES;
