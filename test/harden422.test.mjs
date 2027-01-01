// 4.3.22 — Node Admin simplification, short tag links, remembered nickname,
// ntfy header safety. Behavioural where it can be, source-level where the
// behaviour lives in the browser (the real browser run is in the release notes).

import assert from 'node:assert/strict';
import fs from 'node:fs';

const store = new Map();
globalThis.localStorage = {
	getItem: k => (store.has(k) ? store.get(k) : null),
	setItem: (k, v) => store.set(k, String(v)),
	removeItem: k => store.delete(k)
};
globalThis.window = { location: { origin: 'https://nfc-tap-chat.example-owner.workers.dev', hash: '' } };

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { buildTagLink, setLinkBottles, getLinkBottles, cacheFlowContext } = await import('../client/js/util.tags.js');
const { nfcLinkBudget } = await import('../client/js/util.nfc.js');
const { getSavedName, saveName, entryName, MAX_NAME } = await import('../client/js/util.profile.js');

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.message ? e.message : e)); }
}
console.log('\nv4.3.22');

const KEY = 'K'.repeat(43);

await test('default tag link has no group key and fits NTAG213 on a default workers.dev address', () => {
	store.clear();
	cacheFlowContext({ flowGroup: 'G'.repeat(43) });
	const url = buildTagLink('abCD1234', KEY);
	assert.ok(!url.includes('&g='), url);
	const b = nfcLinkBudget(url);
	assert.ok(b.fitsNtag213, 'bytes=' + b.tagBytes);
	assert.ok(b.tagBytes <= 120, 'comfortable margin, got ' + b.tagBytes);
});

await test('drift-bottle switch adds the group key; the longer link no longer fits NTAG213 on workers.dev', () => {
	store.clear();
	cacheFlowContext({ flowGroup: 'G'.repeat(43) });
	assert.equal(getLinkBottles(), false);
	setLinkBottles(true);
	assert.equal(getLinkBottles(), true);
	const url = buildTagLink('abCD1234', KEY);
	assert.ok(url.includes('&g=' + 'G'.repeat(43)), url);
	assert.ok(!nfcLinkBudget(url).fitsNtag213, 'documents why it is off by default: ' + nfcLinkBudget(url).tagBytes);
	// explicit option wins over the stored switch
	assert.ok(!buildTagLink('abCD1234', KEY, undefined, 1, { bottles: false }).includes('&g='));
	setLinkBottles(false);
});

await test('tag name never enters the link (label is not a link parameter)', () => {
	const src = read('client/js/util.tags.js');
	const fn = src.slice(src.indexOf('export function buildTagLink'), src.indexOf('// The room name shown'));
	assert.ok(!/label|name/i.test(fn.replace(/opts\.|withBottles|tagId|tagKey/g, '')), 'buildTagLink only uses id, key, version and the optional group key');
});

await test('nickname is remembered on this device, trimmed, and used for the next entry', () => {
	store.clear();
	assert.equal(getSavedName(), '');
	assert.ok(/^Guest_[A-Z0-9]{1,4}$/.test(entryName()));
	assert.equal(saveName('  小明  '), true);
	assert.equal(getSavedName(), '小明');
	assert.equal(entryName(), '小明');
	assert.equal(saveName('   '), false);
	assert.equal(getSavedName(), '小明', 'blank never overwrites');
	saveName('x'.repeat(40));
	assert.equal(getSavedName().length, MAX_NAME);
});

await test('nickname memory is wired into rename, login, tag entry and the regenerated login form', () => {
	assert.match(read('client/js/room.js'), /saveName\(name\)/);
	const ui = read('client/js/ui.js');
	assert.match(ui, /if \(success\) saveName\(userName\)/);
	assert.match(ui, /fresh\.value = keep/, 'regenerateLoginForm keeps typed/saved name');
	assert.match(read('client/js/util.tags.js'), /name = entryName\(\)/);
	assert.match(read('client/js/util.nfc.js'), /name = entryName\(\)/);
	assert.match(read('client/js/main.js'), /un\.value = getSavedName\(\)/);
});

await test('avatar photo mode tells the owner what other people see', () => {
	const st = read('client/js/util.settings.js');
	assert.match(st, /avatar-others-preview/);
	assert.match(st, /createOthersViewSVG/);
	assert.match(read('client/js/util.avatar.js'), /export function createOthersViewSVG/);
});

await test('clicks inside dialogs never close the settings panel; Node Admin ignores outside clicks', () => {
	const ui = read('client/js/ui.js');
	assert.match(ui, /closest\('\.app-dialog/);
	assert.match(ui, /settings-tab-admin\.active/);
	assert.ok((ui.match(/outsideCloses &&/g) || []).length >= 2, 'both outside-click paths are guarded');
});

await test('opened from the unboxing page the panel is a full page, not a flyout over an empty room', () => {
	const st = read('client/js/util.settings.js');
	assert.match(st, /classList\.toggle\('settings-fullpage', !!settingsSidebar\._openedFromLogin\)/);
	assert.match(st, /classList\.remove\('settings-fullpage'\)/);
	assert.match(read('client/css/settings-modern.css'), /\.settings-sidebar\.settings-fullpage/);
});

await test('first-run guide: only until the three essentials are done or dismissed; opt-in re-open', () => {
	const a = read('client/js/util.admin.js');
	assert.match(a, /nfc_guide_dismissed/);
	assert.match(a, /filter\(\(i\) => !i\.optional\)\.every\(\(i\) => i\.done\)/);
	assert.match(a, /admin-guide-reopen/);
	assert.match(a, /announceChange\(\)/);
});

await test('first tag on a brand-new node shows no "no master seed" alarm', () => {
	const a = read('client/js/util.admin.js');
	assert.match(a, /if \(tags\.length && !hasMasterSeed\(\)\)/);
});

await test('each sticker carries its own copy / QR / write tools and a byte-size badge', () => {
	const a = read('client/js/util.admin.js');
	for (const s of ['admin.link_copy', "nfc.show_qr", 'nfc.write_tag', 'admin.link_bytes_ok', 'admin.link_bytes_215', 'admin.link_bytes_long', 'nfcLinkBudget(nextUrl)']) {
		assert.ok(a.includes(s), s);
	}
	assert.match(a, /admin-tag-more/, 'name/rotation/hours/reset/delete are folded away');
});

await test('account block explains backup vs owner link and says there is only one admin level', () => {
	const a = read('client/js/util.admin.js');
	for (const s of ['admin.account_backup_h', 'admin.account_link_h', 'admin.account_same', 'admin-owner-link-copy', 'admin-owner-copy']) assert.ok(a.includes(s), s);
});

await test('alert link: four-step guide and a random-topic generator', () => {
	const a = read('client/js/util.admin.js');
	for (const s of ['admin.notify_step1', 'admin.notify_step4', 'admin-notify-generate', "'nfc-'"]) assert.ok(a.includes(s), s);
});

await test('new strings exist in all five languages, keep their {n} placeholder, and no block has duplicate keys', () => {
	const src = read('client/js/util.i18n.js');
	const keys = [...read('client/js/util.admin.js').matchAll(/t\('((?:admin|nfc|settings)\.[a-z0-9_]+)'/g)].map(m => m[1]);
	const fresh = ['admin.guide_title', 'admin.guide_lead', 'admin.guide_step_tag', 'admin.guide_step_backup', 'admin.guide_step_notify', 'admin.guide_step_brand', 'admin.guide_dismiss', 'admin.guide_reopen', 'admin.stickers_title', 'admin.stickers_intro', 'admin.link_bytes_ok', 'admin.link_bytes_215', 'admin.link_bytes_long', 'admin.link_copy', 'admin.tag_more', 'admin.bottles_toggle', 'admin.bottles_note', 'admin.tag_created_long', 'admin.backup_before_tag', 'admin.notify_steps_title', 'admin.notify_step1', 'admin.notify_step2', 'admin.notify_step3', 'admin.notify_step4', 'admin.notify_generate', 'admin.notify_generated', 'admin.account_title', 'admin.account_intro', 'admin.account_backup_h', 'admin.account_backup_d', 'admin.account_link_h', 'admin.account_link_d', 'admin.account_same', 'settings.avatar_photo_note'];
	for (const k of fresh) {
		const hits = [...src.matchAll(new RegExp("'" + k.replace('.', '\\.') + "':\\s*'((?:[^'\\\\]|\\\\.)*)'", 'g'))];
		assert.equal(hits.length, 5, k + ' in ' + hits.length + ' languages');
		if (/\{n\}/.test(hits[0][1])) for (const h of hits) assert.ok(h[1].includes('{n}'), k + ' lost {n}');
	}
	assert.ok(keys.length > 20 && keys.includes('admin.stickers_title'));
	// duplicate keys inside one language block
	const blocks = src.split(/\n\t(?:en|zh|es|fr|de): \{/).slice(1);
	assert.equal(blocks.length, 5);
	for (const blk of blocks) {
		const seen = new Set();
		for (const m of blk.matchAll(/^\t+'([a-z0-9_.]+)':/gm)) {
			assert.ok(!seen.has(m[1]), 'duplicate key ' + m[1]);
			seen.add(m[1]);
		}
	}
});

await test('ntfy: the Title header is plain ASCII even for a Chinese tag name, so a real Headers object accepts it', () => {
	const w = read('worker/index.js');
	assert.match(w, /Title: 'NFC chat'/);
	assert.doesNotThrow(() => new Headers({ 'Content-Type': 'text/plain; charset=utf-8', Title: 'NFC chat' }));
	assert.throws(() => new Headers({ Title: '新留言 — 门口' }), 'documents the failure this avoids');
});

console.log('  4.3.22: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
