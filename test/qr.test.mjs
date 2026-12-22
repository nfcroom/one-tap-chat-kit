// Verify the QR encoder by actually decoding its output.
//
// Encoding a QR code wrongly is easy and produces something that scans as
// garbage, so a round-trip decode is the only acceptable proof. This test
// implements a minimal decoder (unmask, read codewords, de-interleave, check
// Reed-Solomon syndromes) rather than trusting the encoder's own symmetry.
import { encodeQr } from '../client/js/util.qr.js';

// ---- GF(256) ----------------------------------------------------------------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function () {
	let x = 1;
	for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
	for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

const VERSIONS = {
	1: { data: 16, ec: 10, blocks: [[1, 16]], align: [] },
	2: { data: 28, ec: 16, blocks: [[1, 28]], align: [6, 18] },
	3: { data: 44, ec: 26, blocks: [[1, 44]], align: [6, 22] },
	4: { data: 64, ec: 18, blocks: [[2, 32]], align: [6, 26] },
	5: { data: 86, ec: 24, blocks: [[2, 43]], align: [6, 30] },
	6: { data: 108, ec: 16, blocks: [[4, 27]], align: [6, 34] },
	7: { data: 124, ec: 18, blocks: [[4, 31]], align: [6, 22, 38] },
	8: { data: 154, ec: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
	9: { data: 182, ec: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
	10: { data: 216, ec: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] }
};
const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

const MASKS = [
	(x, y) => (x + y) % 2 === 0,
	(x, y) => y % 2 === 0,
	(x, y) => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
	(x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
	(x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
	(x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
];

// ---- Decoder ----------------------------------------------------------------

// Rebuild the function-module map exactly as the encoder does, so the decoder
// knows which modules carry data.
function functionMap(version) {
	const n = version * 4 + 17;
	const fn = [];
	for (let i = 0; i < n; i++) fn.push(new Uint8Array(n));
	const set = (x, y) => { if (x >= 0 && y >= 0 && x < n && y < n) fn[y][x] = 1; };

	for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
		for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy);
	}
	for (const cy of VERSIONS[version].align) {
		for (const cx of VERSIONS[version].align) {
			if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue;
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy);
		}
	}
	for (let i = 0; i < n; i++) { set(i, 6); set(6, i); }
	set(8, n - 8);
	for (let i = 0; i <= 8; i++) { if (i !== 6) { set(i, 8); set(8, i); } }
	for (let i = 0; i < 8; i++) { set(n - 1 - i, 8); set(8, n - 1 - i); }
	if (VERSION_INFO[version] !== undefined) {
		for (let i = 0; i < 18; i++) {
			const a = n - 11 + (i % 3), b = Math.floor(i / 3);
			set(a, b); set(b, a);
		}
	}
	return { n, fn };
}

function readFormatMask(modules, n) {
	// The mask pattern is in bits 10-12 of the format information.
	let bits = 0;
	for (let i = 0; i <= 5; i++) bits |= modules[i][8] << i;
	bits |= modules[7][8] << 6;
	bits |= modules[8][8] << 7;
	bits |= modules[8][7] << 8;
	for (let i = 9; i < 15; i++) bits |= modules[8][14 - i] << i;

	// Compare against the 8 level-M format strings to recover the mask index.
	const FORMAT_INFO = [
		0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
		0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976
	];
	for (let mask = 0; mask < 8; mask++) {
		if (FORMAT_INFO[mask] === bits) return { mask, raw: bits };
	}
	return { mask: -1, raw: bits };
}

function decodeQr(qr) {
	const { n, modules, version } = qr;
	const { fn } = functionMap(version);

	const fmt = readFormatMask(modules, n);
	if (fmt.mask < 0) return { ok: false, why: 'format bits not recognised: 0x' + fmt.raw.toString(16) };
	if (fmt.mask !== qr.mask) return { ok: false, why: 'format mask ' + fmt.mask + ' != reported ' + qr.mask };

	// Undo the mask, then read the data modules in the zigzag order.
	const bits = [];
	let upward = true;
	for (let right = n - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let step = 0; step < n; step++) {
			const y = upward ? n - 1 - step : step;
			for (let dx = 0; dx < 2; dx++) {
				const x = right - dx;
				if (fn[y][x]) continue;
				bits.push(modules[y][x] ^ (MASKS[fmt.mask](x, y) ? 1 : 0));
			}
		}
		upward = !upward;
	}

	const codewords = [];
	for (let i = 0; i + 7 < bits.length; i += 8) {
		let v = 0;
		for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
		codewords.push(v);
	}

	// De-interleave into blocks.
	const info = VERSIONS[version];
	const sizes = [];
	for (const [count, size] of info.blocks) for (let i = 0; i < count; i++) sizes.push(size);
	const blocks = sizes.map(s => new Array(s));
	let idx = 0;
	const maxData = Math.max(...sizes);
	for (let i = 0; i < maxData; i++) {
		for (let b = 0; b < blocks.length; b++) {
			if (i < sizes[b]) blocks[b][i] = codewords[idx++];
		}
	}
	const ecBlocks = blocks.map(() => new Array(info.ec));
	for (let i = 0; i < info.ec; i++) {
		for (let b = 0; b < blocks.length; b++) ecBlocks[b][i] = codewords[idx++];
	}

	// Reed-Solomon syndrome check: all syndromes must be zero for an intact block.
	for (let b = 0; b < blocks.length; b++) {
		const all = blocks[b].concat(ecBlocks[b]);
		for (let s = 0; s < info.ec; s++) {
			let acc = 0;
			for (const byte of all) acc = gfMul(acc, EXP[s]) ^ byte;
			if (acc !== 0) return { ok: false, why: 'RS syndrome ' + s + ' nonzero in block ' + b };
		}
	}

	// Read the payload: mode nibble, length, then bytes.
	const data = [].concat(...blocks);
	let bitPos = 0;
	const readBits = (count) => {
		let v = 0;
		for (let i = 0; i < count; i++) {
			const byte = data[bitPos >>> 3];
			const bit = (byte >>> (7 - (bitPos & 7))) & 1;
			v = (v << 1) | bit;
			bitPos++;
		}
		return v;
	};

	const mode = readBits(4);
	if (mode !== 0b0100) return { ok: false, why: 'unexpected mode ' + mode };
	const len = readBits(version <= 9 ? 8 : 16);
	const out = [];
	for (let i = 0; i < len; i++) out.push(readBits(8));
	const text = new TextDecoder().decode(new Uint8Array(out));
	return { ok: true, text };
}

// ---- Tests ------------------------------------------------------------------

let pass = 0, fail = 0;
function ok(name, cond, extra) {
	if (cond) { pass++; console.log('  PASS', name); }
	else { fail++; console.log('  FAIL', name, extra === undefined ? '' : extra); }
}

console.log('QR round-trip (encode then decode)');
const samples = [
	'https://example.workers.dev/#t=abc12345&k=ABCDEFGHIJKLMNOPQRSTUVWX',
	'https://example.workers.dev/#t=abc12345&k=ABCDEFGHIJKLMNOPQRSTUVWX&owner=abcdefghijklmnop',
	'https://a.co/#room=520&pwd=1314',
	'x',
	'https://example.com/#t=' + 'A'.repeat(20) + '&k=' + 'B'.repeat(24),
	'https://example.com/#' + 'q'.repeat(180),
	'https://example.com/#' + 'z'.repeat(190)
];

for (const text of samples) {
	const label = text.length > 50 ? text.slice(0, 47) + '...' : text;
	try {
		const qr = encodeQr(text);
		const res = decodeQr(qr);
		if (!res.ok) {
			ok('v' + qr.version + ' len=' + text.length + ' ' + label, false, res.why);
		} else if (res.text !== text) {
			ok('v' + qr.version + ' len=' + text.length + ' ' + label, false,
				'\n    got  ' + JSON.stringify(res.text.slice(0, 80)) +
				'\n    want ' + JSON.stringify(text.slice(0, 80)));
		} else {
			ok('v' + qr.version + ' len=' + text.length + ' ' + label, true);
		}
	} catch (e) {
		ok('len=' + text.length + ' ' + label, false, e.message);
	}
}

console.log('\nStructural checks');
{
	const qr = encodeQr('https://example.com/#t=abc12345&k=ABCDEFGHIJKLMNOPQRSTUVWX');
	ok('matrix is square', qr.modules.length === qr.n && qr.modules.every(r => r.length === qr.n));
	ok('size matches version', qr.n === qr.version * 4 + 17);
	ok('mask in range', qr.mask >= 0 && qr.mask <= 7);

	// Finder patterns: a 7x7 square with a dark outer ring (Chebyshev distance
	// 3), a light ring (distance 2), and a dark 3x3 centre.
	const corners = [[0, 0], [0, qr.n - 7], [qr.n - 7, 0]];
	let findersOk = true;
	for (const [y0, x0] of corners) {
		for (let dy = 0; dy < 7; dy++) {
			for (let dx = 0; dx < 7; dx++) {
				const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
				const expected = dist !== 2;
				if (!!qr.modules[y0 + dy][x0 + dx] !== expected) findersOk = false;
			}
		}
	}
	ok('three finder patterns correct', findersOk);

	// Timing patterns alternate.
	let timingOk = true;
	for (let i = 8; i < qr.n - 8; i++) {
		if (!!qr.modules[6][i] !== (i % 2 === 0)) timingOk = false;
		if (!!qr.modules[i][6] !== (i % 2 === 0)) timingOk = false;
	}
	ok('timing patterns alternate', timingOk);

	// Determinism: the same input must produce the same matrix.
	const again = encodeQr('https://example.com/#t=abc12345&k=ABCDEFGHIJKLMNOPQRSTUVWX');
	let same = again.n === qr.n && again.mask === qr.mask;
	for (let y = 0; y < qr.n && same; y++) {
		for (let x = 0; x < qr.n; x++) {
			if (again.modules[y][x] !== qr.modules[y][x]) { same = false; break; }
		}
	}
	ok('encoding is deterministic', same);

	// Different inputs must differ.
	const other = encodeQr('https://example.com/#t=abc12345&k=ABCDEFGHIJKLMNOPQRSTUVWY');
	let differs = other.n !== qr.n || other.mask !== qr.mask;
	for (let y = 0; y < Math.min(qr.n, other.n) && !differs; y++) {
		for (let x = 0; x < Math.min(qr.n, other.n); x++) {
			if (other.modules[y][x] !== qr.modules[y][x]) { differs = true; break; }
		}
	}
	ok('different input gives a different matrix', differs);

	// Every version 1-10 must round-trip.
	let allVersionsOk = true;
	const failures = [];
	for (let v = 1; v <= 10; v++) {
		// Build a string that lands in this version.
		const info = VERSIONS[v];
		const lenBits = v <= 9 ? 8 : 16;
		const maxBytes = Math.floor((info.data * 8 - 4 - lenBits) / 8);
		const minBytes = v === 1 ? 1 : Math.floor((VERSIONS[v - 1].data * 8 - 4 - (v - 1 <= 9 ? 8 : 16)) / 8) + 1;
		const len = Math.min(maxBytes, Math.max(minBytes, 1));
		const text = 'https://e.co/#' + 'a'.repeat(Math.max(0, len - 15)).slice(0, Math.max(0, len - 15));
		const padded = text.length < len ? text + 'b'.repeat(len - text.length) : text.slice(0, len);
		try {
			const q = encodeQr(padded);
			const r = decodeQr(q);
			if (q.version !== v) { allVersionsOk = false; failures.push('v' + v + ' gave v' + q.version); }
			else if (!r.ok) { allVersionsOk = false; failures.push('v' + v + ': ' + r.why); }
			else if (r.text !== padded) { allVersionsOk = false; failures.push('v' + v + ' text mismatch'); }
		} catch (e) {
			allVersionsOk = false;
			failures.push('v' + v + ' threw: ' + e.message);
		}
	}
	ok('all versions 1-10 round-trip', allVersionsOk, failures.join('; '));

	// Too-long input must throw rather than silently truncate.
	let threw = false;
	try { encodeQr('x'.repeat(400)); } catch (e) { threw = true; }
	ok('oversized input throws', threw);
}

console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILURES') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
