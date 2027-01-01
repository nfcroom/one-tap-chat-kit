// 4.3.29 — "I'm the owner" entry on the visitor page (plan V1.5).
//  - the entry shows only in a tag room, once the server has answered, and only while
//    the server says this connection is NOT the owner
//  - a restore from that page returns to the same tag room: the tag link is wiped from
//    the address bar on entry, so it is kept once in this tab (sessionStorage),
//    10 minutes at most, read-once, and only if it looks like a tag fragment

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---- minimal browser stubs ----------------------------------------------------
const registry = new Map();
class El {
	constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.style = {}; this.className = ''; this.id = ''; this._text = ''; this.parentNode = null; this.attrs = {}; }
	set textContent(v) { this._text = String(v == null ? '' : v); }
	get textContent() { return this._text; }
	get firstChild() { return this.children[0] || null; }
	appendChild(c) { c.parentNode = this; this.children.push(c); if (c.id) registry.set(c.id, c); return c; }
	insertBefore(c) { c.parentNode = this; this.children.push(c); if (c.id) registry.set(c.id, c); return c; }
	remove() { if (this.id) registry.delete(this.id); if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; }
	get nextSibling() { return null; }
	setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k] || null; }
	querySelector() { return null; } querySelectorAll() { return []; } addEventListener() {} removeEventListener() {}
	classList = { add() {}, remove() {}, contains() { return false; }, toggle() {} };
}
const stage = new El('div'); const header = new El('div'); header.id = 'main-header'; stage.appendChild(header);
globalThis.document = { head: new El('head'), body: new El('body'), createElement: (t) => new El(t), createTextNode: (t) => ({ nodeValue: t }), getElementById: (id) => registry.get(id) || null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
const replaced = [];
globalThis.window = { location: { origin: 'https://buyer-a.workers.dev', pathname: '/', search: '', hash: '' }, history: { replaceState: (_s, _t, url) => { replaced.push(url); } }, isSecureContext: true, addEventListener() {}, removeEventListener() {} };
globalThis.window.self = globalThis.window; globalThis.window.top = globalThis.window;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => {} } } });
const mem = () => { const s = {}; return { getItem: (k) => (k in s ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: (k) => { delete s[k]; }, _s: s }; };
globalThis.localStorage = mem();
globalThis.sessionStorage = mem();

const { stashTagVisit, takeStashedTagHash, resumeStashedTagVisit, ownerEntryWanted, syncOwnerEntry } = await import('../client/js/util.restore.js');

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const TAG = { tagId: 'DOOR7', tagKey: 'abcdefghijklmnopqrstuvwx', version: 2 };

console.log('\nv4.3.29 owner entry on the visitor page');

await test('stash keeps the tag link once, in this tab only, and gives it back exactly once', () => {
	assert.equal(stashTagVisit(TAG), true);
	assert.equal(globalThis.localStorage.getItem('nfc_resume_visit'), null, 'never written to localStorage');
	const h = takeStashedTagHash();
	assert.equal(h, '#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2');
	assert.equal(takeStashedTagHash(), '', 'second read is empty');
	assert.equal(globalThis.sessionStorage.getItem('nfc_resume_visit'), null);
});

await test('stash: no group key is carried, and bad input is refused', () => {
	assert.equal(stashTagVisit(null), false);
	assert.equal(stashTagVisit({ tagId: 'X', tagKey: '' }), false);
	assert.equal(stashTagVisit({ tagId: 'DO OR', tagKey: 'abcdefghijklmnop', version: 1 }), false, 'a tag id that does not survive as a fragment');
	assert.equal(globalThis.sessionStorage.getItem('nfc_resume_visit'), null);
	stashTagVisit(TAG);
	assert.ok(!/[&?]g=/.test(takeStashedTagHash()));
});

await test('stash expires after 10 minutes and a tampered entry is ignored', () => {
	const put = (o) => globalThis.sessionStorage.setItem('nfc_resume_visit', JSON.stringify(o));
	put({ h: '#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2', at: Date.now() - 9 * 60 * 1000 });
	assert.equal(takeStashedTagHash(), '#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2', '9 minutes is still fine');
	put({ h: '#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2', at: Date.now() - 11 * 60 * 1000 });
	assert.equal(takeStashedTagHash(), '', '11 minutes is too old');
	put({ h: '#room=x&pwd=y', at: Date.now() });
	assert.equal(takeStashedTagHash(), '', 'only a tag fragment is accepted');
	put({ h: '#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2&x=<script>', at: Date.now() });
	assert.equal(takeStashedTagHash(), '');
	globalThis.sessionStorage.setItem('nfc_resume_visit', '{not json');
	assert.equal(takeStashedTagHash(), '');
	assert.equal(globalThis.sessionStorage.getItem('nfc_resume_visit'), null, 'a bad entry is also removed');
});

await test('resume puts the tag link back only when the page has no fragment of its own', () => {
	replaced.length = 0;
	stashTagVisit(TAG);
	window.location.hash = '#t=OTHER&k=zzzzzzzzzzzzzzzz&v=1';
	assert.equal(resumeStashedTagVisit(), false);
	assert.deepEqual(replaced, [], 'a fragment that is already there wins');
	window.location.hash = '';
	assert.equal(resumeStashedTagVisit(), true);
	assert.deepEqual(replaced, ['/#t=DOOR7&k=abcdefghijklmnopqrstuvwx&v=2']);
	assert.equal(resumeStashedTagVisit(), false, 'one use');
});

await test('storage that throws never breaks start-up', () => {
	const keep = globalThis.sessionStorage;
	globalThis.sessionStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
	assert.equal(stashTagVisit(TAG), false);
	assert.equal(takeStashedTagHash(), '');
	assert.equal(resumeStashedTagVisit(), false);
	globalThis.sessionStorage = keep;
});

await test('the entry is due only in a tag room, after the server answered, and when not the owner', () => {
	const base = { tag: TAG, ownerChecked: true, isOwner: false };
	assert.equal(ownerEntryWanted(base), true);
	assert.equal(ownerEntryWanted({ ...base, isOwner: true }), false, 'the owner never sees it');
	assert.equal(ownerEntryWanted({ ...base, ownerChecked: false }), false, 'not before the server has said who you are');
	assert.equal(ownerEntryWanted({ ...base, ownerChecked: undefined }), false);
	assert.equal(ownerEntryWanted({ ...base, tag: null }), false, 'a classic room has none');
	assert.equal(ownerEntryWanted({ ...base, tag: { tagId: 'A' } }), false);
	assert.equal(ownerEntryWanted(null), false);
});

await test('the line is created once, removed when it no longer applies, and never duplicated', () => {
	const visitor = { tag: TAG, ownerChecked: true, isOwner: false };
	syncOwnerEntry(visitor); syncOwnerEntry(visitor);
	const bar = registry.get('owner-entry-bar');
	assert.ok(bar, 'bar exists');
	assert.equal(stage.children.filter((c) => c.id === 'owner-entry-bar').length, 1);
	assert.equal(bar.firstChild.id, 'owner-entry');
	assert.ok(/owner/i.test(bar.firstChild.textContent));
	assert.equal(typeof bar.firstChild.onclick, 'function');
	syncOwnerEntry({ ...visitor, isOwner: true });
	assert.equal(registry.get('owner-entry-bar') || null, null, 'gone once the server says owner');
	syncOwnerEntry(visitor);
	assert.ok(registry.get('owner-entry-bar'));
	syncOwnerEntry({ tag: null, ownerChecked: true, isOwner: false });
	assert.equal(registry.get('owner-entry-bar') || null, null, 'gone when switching to a classic room');
});

await test('wiring: header calls it, the server answer sets it, restore hands over a hook, start-up resumes first', () => {
	const ui = read('client/js/ui.js');
	assert.match(ui, /import \{ syncOwnerEntry \} from '\.\/util\.restore\.js'/);
	assert.match(ui, /setupMobileUIHandlers\(\);\s*syncOwnerEntry\(rd\)/);
	const room = read('client/js/room.js');
	assert.match(room, /rd\.isOwner = !!info\.owner;[\s\S]{0,200}rd\.ownerChecked = true;/);
	const restore = read('client/js/util.restore.js');
	assert.match(restore, /opts\.beforeReload\(\)[\s\S]{0,200}window\.location\.reload\(\)/);
	assert.match(restore, /openRestoreDialog\(\{ beforeReload: \(\) => stashTagVisit\(rd\.tag\) \}\)/);
	const nfc = read('client/js/util.nfc.js');
	const i = nfc.indexOf('export async function applyNfcHash()');
	const j = nfc.indexOf('resumeStashedTagVisit();', i);
	const k = nfc.indexOf('window.location.hash', i);
	assert.ok(i > 0 && j > i && k > j, 'resume runs before the fragment is looked at');
});

await test('the line has copy in all five languages', () => {
	const src = read('client/js/util.i18n.js');
	assert.equal((src.match(/'restore\.visitor_entry':/g) || []).length, 5);
});

await test('claimed bare domain hides the room form and shows the visitor-only notice (five languages)', () => {
	const nfc = read('client/js/util.nfc.js');
	assert.match(nfc, /if \(!isOwner\) \{[\s\S]{0,260}showVisitorOnlyNotice\(\);/);
	assert.match(nfc, /function showVisitorOnlyNotice\(\)[\s\S]{0,1100}form\.style\.display = 'none'/);
	assert.match(nfc, /\.visitor-only-notice \{/);
	const src = read('client/js/util.i18n.js');
	assert.equal((src.match(/'visitor\.owner_only_title':/g) || []).length, 5);
	assert.equal((src.match(/'visitor\.owner_only_desc':/g) || []).length, 5);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.29 owner entry on the visitor page');
