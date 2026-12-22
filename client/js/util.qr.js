// A compact QR code encoder (byte mode, error correction level M).
//
// Written from the ISO/IEC 18004 specification rather than pulled in as a
// dependency, because this product ships with zero third-party network
// requests and a QR generator is the one thing a tag-based product really
// needs: it lets the same link be printed on a card, a poster or packaging.
//
// Supports versions 1-10, which covers URLs up to 213 bytes at level M — far
// more than any tag link needs (a tag link is around 70 bytes).

// ---- Galois field GF(256) with primitive polynomial 0x11D ------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function initGf() {
	let x = 1;
	for (let i = 0; i < 255; i++) {
		EXP[i] = x;
		LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
	if (a === 0 || b === 0) return 0;
	return EXP[LOG[a] + LOG[b]];
}

// Generator polynomial for `degree` error-correction codewords.
function rsGenerator(degree) {
	let poly = [1];
	for (let i = 0; i < degree; i++) {
		const next = new Array(poly.length + 1).fill(0);
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], EXP[i]);
		}
		poly = next;
	}
	return poly;
}

// Reed-Solomon remainder: the error-correction codewords for `data`.
function rsEncode(data, ecLen) {
	const gen = rsGenerator(ecLen);
	const rem = new Array(ecLen).fill(0);
	for (const byte of data) {
		const factor = byte ^ rem[0];
		rem.shift();
		rem.push(0);
		for (let i = 0; i < ecLen; i++) {
			rem[i] ^= gfMul(gen[i + 1], factor);
		}
	}
	return rem;
}

// ---- Version tables (level M) ----------------------------------------------
// Per version: [total data codewords, ec codewords per block, group1 blocks,
// group1 data codewords, group2 blocks, group2 data codewords, alignment centres]

const VERSIONS = {
	1: { data: 16, ecPerBlock: 10, blocks: [[1, 16]], align: [] },
	2: { data: 28, ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
	3: { data: 44, ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
	4: { data: 64, ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
	5: { data: 86, ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
	6: { data: 108, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
	7: { data: 124, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
	8: { data: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
	9: { data: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
	10: { data: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] }
};

// Version information bits (versions 7+), from the specification.
const VERSION_INFO = {
	7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3
};

// Format information for level M with each mask pattern, precomputed.
const FORMAT_INFO = [
	0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
	0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976
];

function sizeOf(version) {
	return version * 4 + 17;
}

// Byte-mode capacity for each version at level M.
function pickVersion(byteLen) {
	for (let v = 1; v <= 10; v++) {
		const info = VERSIONS[v];
		// 4 bits mode + 8/16 bits length + payload
		const lenBits = v <= 9 ? 8 : 16;
		const capacityBits = info.data * 8 - 4 - lenBits;
		if (byteLen * 8 <= capacityBits) return v;
	}
	return null;
}

// ---- Matrix construction ----------------------------------------------------

function createMatrix(version) {
	const n = sizeOf(version);
	const modules = [];
	const isFunction = [];
	for (let i = 0; i < n; i++) {
		modules.push(new Uint8Array(n));
		isFunction.push(new Uint8Array(n));
	}
	return { n, modules, isFunction };
}

function setFunction(m, x, y, dark) {
	if (x < 0 || y < 0 || x >= m.n || y >= m.n) return;
	m.modules[y][x] = dark ? 1 : 0;
	m.isFunction[y][x] = 1;
}

function placeFinder(m, cx, cy) {
	for (let dy = -4; dy <= 4; dy++) {
		for (let dx = -4; dx <= 4; dx++) {
			const x = cx + dx, y = cy + dy;
			if (x < 0 || y < 0 || x >= m.n || y >= m.n) continue;
			const dist = Math.max(Math.abs(dx), Math.abs(dy));
			// The 7x7 pattern plus the one-module separator.
			const dark = dist !== 2 && dist !== 4;
			setFunction(m, x, y, dark);
		}
	}
}

function placeAlignment(m, cx, cy) {
	for (let dy = -2; dy <= 2; dy++) {
		for (let dx = -2; dx <= 2; dx++) {
			setFunction(m, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
		}
	}
}

function placeTiming(m) {
	for (let i = 8; i < m.n - 8; i++) {
		const dark = i % 2 === 0;
		if (!m.isFunction[6][i]) setFunction(m, i, 6, dark);
		if (!m.isFunction[i][6]) setFunction(m, 6, i, dark);
	}
}

function placeDarkModule(m) {
	setFunction(m, 8, m.n - 8, true);
}

function reserveFormatAreas(m) {
	for (let i = 0; i <= 8; i++) {
		if (i !== 6) {
			if (!m.isFunction[8][i]) setFunction(m, i, 8, false);
			if (!m.isFunction[i][8]) setFunction(m, 8, i, false);
		}
	}
	for (let i = 0; i < 8; i++) {
		if (!m.isFunction[8][m.n - 1 - i]) setFunction(m, m.n - 1 - i, 8, false);
		if (!m.isFunction[m.n - 1 - i][8]) setFunction(m, 8, m.n - 1 - i, false);
	}
}

function placeVersionInfo(m, version) {
	const bits = VERSION_INFO[version];
	if (bits === undefined) return;
	for (let i = 0; i < 18; i++) {
		const bit = ((bits >>> i) & 1) === 1;
		const a = m.n - 11 + (i % 3);
		const b = Math.floor(i / 3);
		setFunction(m, a, b, bit);
		setFunction(m, b, a, bit);
	}
}

function drawFormatBits(m, mask) {
	const bits = FORMAT_INFO[mask];
	for (let i = 0; i <= 5; i++) setFunction(m, 8, i, ((bits >>> i) & 1) === 1);
	setFunction(m, 8, 7, ((bits >>> 6) & 1) === 1);
	setFunction(m, 8, 8, ((bits >>> 7) & 1) === 1);
	setFunction(m, 7, 8, ((bits >>> 8) & 1) === 1);
	for (let i = 9; i < 15; i++) setFunction(m, 14 - i, 8, ((bits >>> i) & 1) === 1);

	for (let i = 0; i < 8; i++) setFunction(m, m.n - 1 - i, 8, ((bits >>> i) & 1) === 1);
	for (let i = 8; i < 15; i++) setFunction(m, 8, m.n - 15 + i, ((bits >>> i) & 1) === 1);
	setFunction(m, 8, m.n - 8, true);
}

// ---- Data placement ---------------------------------------------------------

function buildCodewords(bytes, version) {
	const info = VERSIONS[version];
	const lenBits = version <= 9 ? 8 : 16;

	const bits = [];
	const push = (value, len) => {
		for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
	};
	push(0b0100, 4);                     // byte mode
	push(bytes.length, lenBits);
	for (const b of bytes) push(b, 8);

	// Terminator: up to 4 zero bits, then pad to a byte boundary.
	const capacityBits = info.data * 8;
	for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0);
	while (bits.length % 8 !== 0) bits.push(0);

	const data = [];
	for (let i = 0; i < bits.length; i += 8) {
		let v = 0;
		for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
		data.push(v);
	}
	// Pad codewords alternate 0xEC and 0x11.
	let pad = 0;
	while (data.length < info.data) {
		data.push(pad % 2 === 0 ? 0xec : 0x11);
		pad++;
	}

	// Split into blocks, compute EC per block, then interleave.
	const dataBlocks = [];
	const ecBlocks = [];
	let offset = 0;
	for (const [count, size] of info.blocks) {
		for (let i = 0; i < count; i++) {
			const block = data.slice(offset, offset + size);
			offset += size;
			dataBlocks.push(block);
			ecBlocks.push(rsEncode(block, info.ecPerBlock));
		}
	}

	const out = [];
	const maxData = Math.max(...dataBlocks.map(b => b.length));
	for (let i = 0; i < maxData; i++) {
		for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
	}
	for (let i = 0; i < info.ecPerBlock; i++) {
		for (const block of ecBlocks) out.push(block[i]);
	}
	return out;
}

function placeData(m, codewords) {
	let bitIndex = 0;
	const totalBits = codewords.length * 8;
	let upward = true;

	for (let right = m.n - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;         // skip the vertical timing column
		for (let step = 0; step < m.n; step++) {
			const y = upward ? m.n - 1 - step : step;
			for (let dx = 0; dx < 2; dx++) {
				const x = right - dx;
				if (m.isFunction[y][x]) continue;
				let dark = false;
				if (bitIndex < totalBits) {
					dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
					bitIndex++;
				}
				m.modules[y][x] = dark ? 1 : 0;
			}
		}
		upward = !upward;
	}
}

// ---- Masking ----------------------------------------------------------------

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

function applyMask(m, mask) {
	for (let y = 0; y < m.n; y++) {
		for (let x = 0; x < m.n; x++) {
			if (m.isFunction[y][x]) continue;
			if (MASKS[mask](x, y)) m.modules[y][x] ^= 1;
		}
	}
}

// Penalty score, used to pick the least visually confusing mask.
function penalty(m) {
	let score = 0;
	const n = m.n;

	// Rule 1: runs of 5+ same colour in a row or column.
	for (let y = 0; y < n; y++) {
		let run = 1;
		for (let x = 1; x < n; x++) {
			if (m.modules[y][x] === m.modules[y][x - 1]) {
				run++;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (let x = 0; x < n; x++) {
		let run = 1;
		for (let y = 1; y < n; y++) {
			if (m.modules[y][x] === m.modules[y - 1][x]) {
				run++;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}

	// Rule 2: 2x2 blocks of the same colour.
	for (let y = 0; y < n - 1; y++) {
		for (let x = 0; x < n - 1; x++) {
			const v = m.modules[y][x];
			if (v === m.modules[y][x + 1] && v === m.modules[y + 1][x] && v === m.modules[y + 1][x + 1]) {
				score += 3;
			}
		}
	}

	// Rule 4: dark/light balance.
	let dark = 0;
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) dark += m.modules[y][x];
	const percent = (dark * 100) / (n * n);
	score += Math.floor(Math.abs(percent - 50) / 5) * 10;

	return score;
}

// ---- Public API -------------------------------------------------------------

/**
 * Encode `text` and return the module matrix.
 * @returns {{n:number, modules:Uint8Array[], version:number, mask:number}}
 */
export function encodeQr(text) {
	const bytes = new TextEncoder().encode(String(text));
	const version = pickVersion(bytes.length);
	if (!version) throw new Error('qr: text too long (max 213 bytes at level M)');

	const codewords = buildCodewords(bytes, version);

	let best = null;
	for (let mask = 0; mask < 8; mask++) {
		const m = createMatrix(version);
		placeFinder(m, 3, 3);
		placeFinder(m, m.n - 4, 3);
		placeFinder(m, 3, m.n - 4);
		for (const cy of VERSIONS[version].align) {
			for (const cx of VERSIONS[version].align) {
				// Skip the three corners already occupied by finder patterns.
				if ((cx === 6 && cy === 6) ||
					(cx === 6 && cy === m.n - 7) ||
					(cx === m.n - 7 && cy === 6)) continue;
				placeAlignment(m, cx, cy);
			}
		}
		placeTiming(m);
		placeDarkModule(m);
		reserveFormatAreas(m);
		placeVersionInfo(m, version);
		placeData(m, codewords);
		applyMask(m, mask);
		drawFormatBits(m, mask);

		const score = penalty(m);
		if (!best || score < best.score) best = { m, mask, score };
	}

	return {
		n: best.m.n,
		modules: best.m.modules,
		version,
		mask: best.mask
	};
}

/**
 * Render `text` as a QR code into a canvas element.
 */
export function renderQrTo(text, opts = {}) {
	const size = opts.size || 220;
	const margin = opts.margin === undefined ? 4 : opts.margin;
	const dark = opts.dark || '#000000';
	const light = opts.light || '#ffffff';

	const qr = encodeQr(text);
	const total = qr.n + margin * 2;
	const scale = Math.max(1, Math.floor(size / total));
	const px = scale * total;

	const canvas = document.createElement('canvas');
	canvas.width = px;
	canvas.height = px;
	canvas.setAttribute('role', 'img');
	canvas.setAttribute('aria-label', 'QR code');

	const ctx = canvas.getContext('2d');
	ctx.fillStyle = light;
	ctx.fillRect(0, 0, px, px);
	ctx.fillStyle = dark;
	for (let y = 0; y < qr.n; y++) {
		for (let x = 0; x < qr.n; x++) {
			if (qr.modules[y][x]) {
				ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
			}
		}
	}
	return canvas;
}
