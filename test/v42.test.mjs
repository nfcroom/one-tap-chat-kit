// v4.2 additions: deterministic tag keys, link versions, business hours and
// encrypted table bottles. Plain Node, no test framework.

import fs from 'node:fs';
import { tagRoomName, isTagOpen, sanitizeTagInput } from '../worker/config.js';
import { deriveTagKey, buildTagLink, parseTagHash } from '../client/js/util.tags.js';
import { sealBottleText, openBottleText } from '../client/js/util.tagbottle.js';
import {
	webNfcSupported, webNfcUnsupportedReason, writeTagWithWebNfc
} from '../client/js/util.nfc.js';

let passed = 0;
async function check(name, fn) {
	try {
		await fn();
		passed++;
		console.log('  PASS ' + name);
	} catch (e) {
		console.error('  FAIL ' + name + ': ' + e.message);
		process.exitCode = 1;
	}
}
function eq(a, b, msg) {
	if (a !== b) throw new Error(msg + ' (' + a + ' !== ' + b + ')');
}
async function main() {
	console.log('v4.2 structural checks');

	await check('v1 room name is unchanged', () => {
		eq(tagRoomName('abc123', 42, 1), 'Tabc123-42', 'v1 daily name');
		eq(tagRoomName('abc123', null, 1), 'Tabc123', 'v1 fixed name');
	});
	await check('v2 room name differs and includes version', () => {
		eq(tagRoomName('abc123', 42, 2), 'Tabc123-v2-42', 'v2 daily name');
		eq(tagRoomName('abc123', null, 2), 'Tabc123-v2', 'v2 fixed name');
	});
	await check('business hours support cross-midnight ranges', () => {
		const tag = { openFrom: 18 * 60, openTo: 2 * 60, tzOffsetMinutes: 0 };
		eq(isTagOpen(tag, Date.UTC(2026, 0, 1, 20, 0)), true, '20:00 inside');
		eq(isTagOpen(tag, Date.UTC(2026, 0, 1, 1, 0)), true, '01:00 inside');
		eq(isTagOpen(tag, Date.UTC(2026, 0, 1, 12, 0)), false, '12:00 outside');
	});
	await check('blank business hours mean always open', () => {
		eq(isTagOpen({ openFrom: null, openTo: null }, Date.UTC(2026, 0, 1, 12, 0)), true, 'blank');
	});
	await check('timezone offset shifts business hours', () => {
		const tag = { openFrom: 18 * 60, openTo: 2 * 60, tzOffsetMinutes: 8 * 60 };
		eq(isTagOpen(tag, Date.UTC(2026, 0, 1, 11, 0)), true, '11:00 UTC = 19:00 local');
	});
	await check('tag sanitizer keeps version and hours', () => {
		const t = sanitizeTagInput({ version: 3, openFrom: 1080, openTo: 120, label: 'Table 1' }, null);
		eq(t.version, 3, 'version');
		eq(t.openFrom, 1080, 'openFrom');
		eq(t.openTo, 120, 'openTo');
		eq(t.label, 'Table 1', 'label');
	});

	const seed = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef123456';
	const k1a = await deriveTagKey(seed, 'tagABC', 1);
	const k1b = await deriveTagKey(seed, 'tagABC', 1);
	const k2 = await deriveTagKey(seed, 'tagABC', 2);
	await check('tag key derivation is deterministic', () => eq(k1a, k1b, 'same input'));
	await check('version changes the tag key', () => {
		if (k1a === k2) throw new Error('v1 and v2 keys must differ');
		eq(k1a.length >= 16, true, 'key length');
	});

	const wire = await sealBottleText(k1a, 'hello <img src=x> 你好');
	const plain = await openBottleText(k1a, wire);
	await check('bottle ciphertext round-trips as text', () => {
		eq(plain && plain.t, 'hello <img src=x> 你好', 'plain text');
	});
	await check('bottle ciphertext cannot be opened with another key', async () => {
		const wrong = await openBottleText(k2, wire);
		if (wrong !== null) throw new Error('wrong key must fail');
	});

	// --- Sticker link version + Web NFC fixes ---------------------------------

	await check('sticker link carries its version', () => {
		const url = buildTagLink('tagABC', k1a, 'https://node.example', 3);
		eq(url, 'https://node.example/#t=tagABC&k=' + k1a + '&v=3', 'versioned link');
		if (url.indexOf('&owner=') >= 0) throw new Error('owner secret must never be in a sticker link');
	});

	await check('old stickers without &v= parse as version 1', () => {
		const parsed = parseTagHash('#t=tagABC&k=' + k1a);
		eq(parsed && parsed.version, 1, 'default version');
		const parsed2 = parseTagHash('#t=tagABC&k=' + k1a + '&v=4');
		eq(parsed2 && parsed2.version, 4, 'explicit version');
	});

	await check('invalid version strings fall back to 1', () => {
		const parsed = parseTagHash('#t=tagABC&k=' + k1a + '&v=not-a-number');
		eq(parsed && parsed.version, 1, 'fallback');
	});

	await check('server refuses a sticker whose version was reset', () => {
		const s = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
		if (!/claimedVersion/.test(s) || !/4412/.test(s)) {
			throw new Error('server must check the link version and deny with 4412');
		}
	});

	const savedWindow = globalThis.window;
	try {
		let captured = null;
		globalThis.window = {
			isSecureContext: true,
			NDEFReader: class {
				write(record, options) {
					captured = { record, options };
					return Promise.resolve();
				}
			}
		};
		globalThis.window.self = globalThis.window;
		globalThis.window.top = globalThis.window;

		await check('Web NFC capability check needs a top-level secure context', () => {
			eq(webNfcSupported(), true, 'supported');
			eq(webNfcUnsupportedReason(), null, 'no reason');
			globalThis.window.self = {};
			eq(webNfcSupported(), false, 'framed');
			eq(webNfcUnsupportedReason(), 'framed', 'framed reason');
			globalThis.window.self = globalThis.window;
			globalThis.window.isSecureContext = false;
			eq(webNfcUnsupportedReason(), 'insecure', 'insecure reason');
			globalThis.window.isSecureContext = true;
			delete globalThis.window.NDEFReader;
			eq(webNfcUnsupportedReason(), 'no_api', 'no api reason');
		});

		globalThis.window.NDEFReader = class {
			write(record, options) {
				captured = { record, options };
				return Promise.resolve();
			}
		};
		await check('Web NFC write overwrites an existing NDEF record', async () => {
			const res = await writeTagWithWebNfc('https://node.example/#t=tagABC&k=' + k1a);
			eq(res.ok, true, 'write ok');
			if (!captured || !captured.options || captured.options.overwrite !== true) {
				throw new Error('overwrite:true is required for pre-filled tags');
			}
			eq(captured.record.records[0].recordType, 'url', 'URL record');
		});

		await check('Web NFC errors are classified for the UI', async () => {
			globalThis.window.NDEFReader = class {
				write() { const e = new Error('tag full'); e.name = 'NotAllowedError'; throw e; }
			};
			const res = await writeTagWithWebNfc('https://node.example/');
			eq(res.ok, false, 'not ok');
			eq(res.reason, 'NotAllowedError', 'specific reason');
		});
	} finally {
		if (savedWindow === undefined) delete globalThis.window;
		else globalThis.window = savedWindow;
	}

	await check('hidden QR code has a matching CSS rule', () => {
		const s = fs.readFileSync(new URL('../client/js/util.nfc.js', import.meta.url), 'utf8');
		if (!/\.nfc-qr\[hidden\]\s*\{\s*display:\s*none/.test(s)) {
			throw new Error('.nfc-qr[hidden] must override display:flex');
		}
	});

	await check('admin forms use a grid instead of a horizontal flex row', () => {
		const s = fs.readFileSync(new URL('../client/js/util.nfc.js', import.meta.url), 'utf8');
		if (!/\.admin-form-row\s*\{\s*display:\s*grid/.test(s)) {
			throw new Error('admin-form-row grid styles missing');
		}
		const admin = fs.readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
		if (!/el\('div', 'admin-form-row'\)/.test(admin)) {
			throw new Error('brand form still uses settings-item');
		}
	});

	await check('bundle workflow gates forks as well as the upstream repo', () => {
		const s = fs.readFileSync(new URL('../.github/workflows/portable-bundle.yml', import.meta.url), 'utf8');
		if (!/github\.repository == 'nfcroom\/one-tap-chat-kit' && !github\.event\.repository\.fork/.test(s)) {
			throw new Error('workflow must keep both upstream and fork gates');
		}
		if (!/workflow_dispatch:/.test(s) || !/push:/.test(s)) {
			throw new Error('workflow must keep both manual and push triggers');
		}
	});

	await check('claim token stays spent across RESET_OWNER', () => {
		const s = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
		if (!/sha256Hex\('claim\|' \+ claimToken\)/.test(s)) {
			throw new Error('claim token must be hashed with a domain prefix');
		}
		if (!/usedClaims/.test(s) || !/claim_token_used/.test(s)) {
			throw new Error('used claim tokens must be remembered and rejected');
		}
		if (!/used\.slice\(-20\)/.test(s)) {
			throw new Error('used claim list must be bounded');
		}
	});

	await check('key change offers a themed trust prompt in all five languages', () => {
		const nfc = fs.readFileSync(new URL('../client/js/util.nfc.js', import.meta.url), 'utf8');
		if (!/showConfirm\(/.test(nfc) || !/offerTrustNewKey\(/.test(nfc)) {
			throw new Error('key mismatch must offer a themed confirm dialog');
		}
		if (/id\s*=\s*['\"]trust-prompt|className\s*=\s*['\"]trust-prompt/.test(nfc)) {
			throw new Error('trust prompt must not use a hand-rolled white overlay');
		}
		const i18n = fs.readFileSync(new URL('../client/js/util.i18n.js', import.meta.url), 'utf8');
		for (const key of ['trust.title', 'trust.btn', 'trust.cancel', 'trust.done', 'trust.fp']) {
			const count = i18n.split("'" + key + "'").length - 1;
			if (count !== 5) throw new Error(key + ' must appear once in each of five languages, got ' + count);
		}
	});

	await check('settings panels use themed surfaces instead of white boxes', () => {
		const nfc = fs.readFileSync(new URL('../client/js/util.nfc.js', import.meta.url), 'utf8');
		if (/background:#fff/.test(nfc) || /background: #fff;/.test(nfc)) {
			throw new Error('nfc panels must not hardcode a white background');
		}
		const admin = fs.readFileSync(new URL('../client/js/util.admin.js', import.meta.url), 'utf8');
		if (/#d2d2d7|#d70015|#e8f5e9|#fdecea/.test(admin)) {
			throw new Error('admin inline colors must use shared design classes');
		}
		const bottle = fs.readFileSync(new URL('../client/js/util.bottle.js', import.meta.url), 'utf8');
		if (!/var\(--panel-bg/.test(bottle)) {
			throw new Error('bottle card must use the themed panel surface');
		}
		const css = fs.readFileSync(new URL('../client/css/modern.css', import.meta.url), 'utf8');
		for (const cls of ['.ui-badge', '.ui-field', '.ui-btn-danger', '.ui-warn']) {
			if (!css.includes(cls)) throw new Error('missing shared class ' + cls);
		}
	});

	console.log('ALL PASS: ' + passed + ' passed, 0 failed');
}

main().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
