// 4.3.19 regressions:
//  - admin panel quick-start strip is genuinely first, with no double numbering,
//    and the advanced block title lives inside <summary>;
//  - 8-character offline-mail warning appears while typing and states the fix;
//  - owner-only https webhook settings + universal payload + separate cooldowns;
//  - "online members" includes yourself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ChatRoom } from '../worker/index.js';
import { sha256Hex } from '../worker/utils.js';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
function makeStorage() {
	const map = new Map();
	return {
		map,
		async get(k) { return map.get(k); },
		async put(k, v) { map.set(k, v); },
		async delete(k) { if ([].concat(k).length > 128) throw new RangeError('storage.delete: at most 128 keys per call (got ' + [].concat(k).length + ')'); for (const key of [].concat(k)) map.delete(key); },
		async list({ prefix = '' } = {}) { const o = new Map(); for (const [k, v] of map) if (k.startsWith(prefix)) o.set(k, v); return o; },
		async getAlarm() { return null; }, async setAlarm() {}
	};
}
const mk = (env = {}) => new ChatRoom({ storage: makeStorage(), blockConcurrencyWhile: (f) => f() }, env);
const OWNER = 'a'.repeat(24);
async function adminCall(r, path, body, secret = OWNER) {
	const req = new Request('https://node.example' + path, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json', 'x-owner-secret': secret },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const res = await r.handleApi(req, new URL(req.url));
	return { status: res.status, json: await res.clone().json() };
}

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e)); }
}

console.log('\n4.3.19 admin layout and wording');

await test('4.3.22: guide first, then stickers, alerts, account; the old NFC-link/owner-credential blocks are gone from the owner tab', () => {
	const settings = read('client/js/util.settings.js');
	assert.ok(settings.includes("${isOwner ? adminSectionHtml() : ''}"), 'admin section is mounted');
	assert.ok(/<details class="settings-section admin-legacy-nfc">[^]*nfcSettingsSectionHtml\(\)/.test(settings), 'the old NFC sticker link / owner credential blocks survive only inside a folded legacy details');
	const admin = read('client/js/util.admin.js');
	const render = admin.slice(admin.indexOf('function render(body, state)'), admin.indexOf('function quickStartBlock()'));
	const order = ['quickStartBlock()', 'tagsBlock(', 'notifyBlock(', 'accountBlock()'].map(k => render.indexOf('body.appendChild(' + k));
	assert.ok(order.every(i => i >= 0) && order.every((v, i) => i === 0 || v > order[i - 1]), 'order: guide, stickers, alerts, account ' + order);
});

await test('the first-run guide has no numeric prefixes (it uses check marks) in any language', () => {
	const admin = read('client/js/util.admin.js');
	assert.match(admin, /el\('ul', 'admin-quickstart-list'\)/);
	const i18n = read('client/js/util.i18n.js');
	for (const k of ['admin.guide_step_tag', 'admin.guide_step_backup', 'admin.guide_step_notify', 'admin.guide_step_brand']) {
		const hits = [...i18n.matchAll(new RegExp("'" + k + "':\\s*'([^']*)'", 'g'))];
		assert.equal(hits.length, 5, k + ' must exist in 5 languages');
		for (const [, v] of hits) assert.ok(!/^\s*\d+[.)、]\s*/.test(v), k + ' has a numeric prefix: ' + v);
	}
});

await test('advanced <details> has its title inside <summary>, not as a separate title above it', () => {
	const admin = read('client/js/util.admin.js');
	const render = admin.slice(admin.indexOf('function render(body, state)'), admin.indexOf('function quickStartBlock()'));
	assert.ok(!/advanced\.appendChild\(sectionTitle/.test(render), 'no title before summary');
	assert.match(render, /summary\.appendChild\(titleNode\)/);
	assert.match(render, /t\('admin\.advanced', 'More options'\)/);
});

await test('the 8-character explanation, owner/visitor split and short form warning exist in all five languages', () => {
	const i18n = read('client/js/util.i18n.js');
	const vals = (k) => [...i18n.matchAll(new RegExp("'" + k + "':\\s*'(.*)'\\s*,?\\s*$", 'gm'))].map(m => m[1]);
	for (const k of ['system.mail_need_pwd', 'system.mail_need_pwd_alone', 'system.mail_need_pwd_owner', 'ui.pwd_short_warn', 'ui.ph_password']) {
		assert.equal(vals(k).length, 5, k + ' must exist in 5 languages');
	}
	for (const k of ['system.mail_need_pwd_alone', 'system.mail_need_pwd_owner', 'ui.pwd_short_warn', 'ui.ph_password']) {
		for (const v of vals(k)) assert.match(v, /8/, k + ' must state the 8-character rule');
	}
	// Visitor hint must not send them into a new dead-letter room.
	for (const v of vals('system.mail_need_pwd')) {
		assert.ok(!/re-enter|重新进入|nueva sala|nouvelle salle|neuer Raum/.test(v), 'visitor hint must not tell visitors to open a new room');
	}
	const zhVisitor = vals('system.mail_need_pwd').find(v => /[\u4e00-\u9fff]/.test(v)) || '';
	assert.match(zhVisitor, /房主需要重建房间/);
	const zhOwner = vals('system.mail_need_pwd_owner').find(v => /[\u4e00-\u9fff]/.test(v)) || '';
	assert.match(zhOwner, /重建房间/);
	const zhAlone = vals('system.mail_need_pwd_alone').find(v => /[\u4e00-\u9fff]/.test(v)) || '';
	assert.match(zhAlone, /消息无法送达/);
	const room = read('client/js/room.js');
	assert.match(room, /rd\.alone\s*\?\s*\{\s*ok: false, msg: t\('system\.mail_need_pwd_alone'/);
	// One-line inline warning, detailed explanation lives in the manual.
	for (const v of vals('ui.pwd_short_warn')) assert.ok(v.length < 100, 'inline warning must stay one short line');
	for (const v of vals('ui.ph_password')) assert.ok(!/1 character|1 个字符|1 carácter|1 caractère|1 Zeichen/.test(v), 'placeholder must not contradict the 8-char rule');
	const ui = read('client/js/ui.js');
	assert.match(ui, /class="pwd-hint" hidden/);
	assert.match(ui, /export function updatePwdHint/);
	assert.match(ui, /input\.matches\('\.input-group input\[type="password"\]'\)/);
	assert.match(ui, /import\s*\{\s*MAILBOX_MIN_PASSWORD\s*\}\s*from\s*'\.\/util\.roomkeys\.js'/);
	assert.ok(!/const MAILBOX_MIN_PASSWORD\s*=/.test(ui), 'ui.js must not duplicate the 8-char minimum');
	// The hint must be a sibling after .input-group, never inside it: the
	// bottom-anchored Random button is positioned relative to .input-group.
	const form = ui.match(/generateLoginForm[\s\S]*?return `([\s\S]*?)`;/);
	assert.ok(form, 'generateLoginForm template found');
	const tpl = form[1].replace(/\r\n/g, '\n');
	const groupEnd = tpl.indexOf('</div>\n\t\t\t<div class="pwd-hint"');
	assert.ok(groupEnd > 0 && form[1].indexOf('class="pwd-random"') < groupEnd,
		'pwd-hint must sit outside .input-group after the Random button');
	assert.match(ui, /input\.closest\('\._?pwd-field'\)|input\.closest\('\.pwd-field'\)/);
	assert.match(room, /MAILBOX_MIN_PASSWORD/);
	assert.match(room, /rd\.isOwner\s*\?\s*\{\s*ok: false, msg: t\('system\.mail_need_pwd_owner'/);
	assert.ok(!/needs a room password of at least 8 characters/.test(room), 'old dead-end wording removed');
});

console.log('\n4.3.19 owner webhook settings');

await test('only the owner may read or set notifyUrl; http / credentials / private hosts are rejected', async () => {
	const r = mk();
	const node = await r.loadNode();
	node.ownerHash = sha256Hex(OWNER);
	await r.state.storage.put('node', node);
	assert.equal((await adminCall(r, '/api/admin/state', undefined, 'wrong')).status, 403);
	assert.equal((await adminCall(r, '/api/admin/notify', { url: 'https://ntfy.sh/abc' }, 'wrong')).status, 403);
	for (const bad of ['http://ntfy.sh/abc', 'https://user:pw@ntfy.sh/abc', 'https://127.0.0.1/hook', 'https://localhost/hook', 'https://192.168.1.5/hook', 'https://example.com/' + 'x'.repeat(600)]) {
		const res = await adminCall(r, '/api/admin/notify', { url: bad });
		assert.equal(res.status, 400, 'must reject ' + bad.slice(0, 40));
		assert.equal(res.json.error, 'bad_url');
	}
	const saved = await adminCall(r, '/api/admin/notify', { url: 'https://ntfy.sh/my-topic' });
	assert.equal(saved.status, 200);
	assert.equal(saved.json.notifyUrl, 'https://ntfy.sh/my-topic');
	const state = await adminCall(r, '/api/admin/state');
	assert.equal(state.json.notifyUrl, 'https://ntfy.sh/my-topic');
	const cleared = await adminCall(r, '/api/admin/notify', { url: '' });
	assert.equal(cleared.status, 200);
	assert.equal((await adminCall(r, '/api/admin/state')).json.notifyUrl, '');
});

await test('test-notification sends the universal payload to Discord/Bark/Slack and plain text to ntfy.sh', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.ownerHash = sha256Hex(OWNER);
		await r.state.storage.put('node', node);
		const discord = await adminCall(r, '/api/admin/notify', { url: 'https://discord.com/api/webhooks/1/abc', test: true });
		assert.equal(discord.status, 200);
		assert.equal(discord.json.delivered, true);
		const json = JSON.parse(calls[0].opts.body);
		for (const k of ['content', 'text', 'body', 'message', 'title']) assert.ok(typeof json[k] === 'string' && json[k].length, k);
		assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');

		await adminCall(r, '/api/admin/notify', { url: 'https://ntfy.sh/my-topic', test: true });
		assert.match(calls[1].opts.headers['Content-Type'], /^text\/plain/);
		assert.ok(!calls[1].opts.body.trim().startsWith('{'), 'ntfy.sh gets plain text, not JSON');
		// 4.3.22: the Title header is fixed ASCII (a non-Latin-1 header value makes fetch throw); wording is in the body.
		assert.match(calls[1].opts.headers.Title, /^[\x20-\x7e]+$/);
		assert.ok(calls[1].opts.body.length > 10);

		const prevFail = globalThis.fetch;
		globalThis.fetch = async () => new Response('nope', { status: 404 });
		const failed = await adminCall(r, '/api/admin/notify', { url: 'https://api.day.app/key', test: true });
		assert.equal(failed.status, 502);
		assert.equal(failed.json.error, 'test_failed');
		globalThis.fetch = prevFail;
	} finally {
		globalThis.fetch = prev;
	}
});

await test('message alerts use a 1-minute cooldown and tap alerts keep 10 minutes', async () => {
	const calls = [];
	const prev = globalThis.fetch;
	globalThis.fetch = async (url, opts) => { calls.push(opts); return new Response('ok', { status: 200 }); };
	try {
		const r = mk();
		const node = await r.loadNode();
		node.notifyUrl = 'https://ntfy.sh/taxi';
		await r.state.storage.put('node', node);
		await r.notifyMailbox('chan1');
		await r.notifyMailbox('chan1');
		assert.equal(calls.length, 1, 'second mailbox alert within 1 min must be throttled');
		r.lastNotifyAt['m:chan1'] = Date.now() - 61000;
		await r.notifyMailbox('chan1');
		assert.equal(calls.length, 2, 'mailbox alert after 1 min must be sent');
		await r.notifyRoomEntry('chan2');
		assert.equal(calls.length, 3);
		await r.notifyRoomEntry('chan2');
		assert.equal(calls.length, 3, 'tap alert within 10 min must be throttled');
		r.lastNotifyAt['chan2'] = Date.now() - 601000;
		await r.notifyRoomEntry('chan2');
		assert.equal(calls.length, 4, 'tap alert after 10 min must be sent');
	} finally {
		globalThis.fetch = prev;
	}
});

await test('admin panel renders the notify input and test button for the owner', async () => {
	class El {
		constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.className = ''; this._text = ''; this.attrs = {}; this.style = {}; this.classList = { add() {}, remove() {}, toggle() {} }; this.id = ''; this.hidden = false; this.disabled = false; }
		set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
		get textContent() { return this._text || this.children.map(c => c.textContent).join(''); }
		set innerHTML(v) { this._text = String(v); this.children = []; }
		get innerHTML() { return this._text; }
		appendChild(c) { this.children.push(c); return c; }
		remove() {}
		querySelector(sel) {
			for (const c of this.children) {
				if ((sel.startsWith('#') && c.id === sel.slice(1)) || c.className.split(/\s+/).includes(sel.replace(/^\./, ''))) return c;
				const f = c.querySelector(sel);
				if (f) return f;
			}
			return null;
		}
		querySelectorAll(sel) {
			const out = [];
			const walk = (node) => { for (const c of node.children) { if (c.className.split(/\s+/).includes(sel.replace(/^\./, ''))) out.push(c); walk(c); } };
			walk(this);
			return out;
		}
		setAttribute(k, v) { this.attrs[k] = v; }
	}
	globalThis.document = {
		createElement: (tag) => new El(tag),
		getElementById: () => null
	};
	globalThis.window = { dispatchEvent() {}, location: { reload() {} } };
	globalThis.localStorage = { getItem: () => null, setItem() {} };
	globalThis.fetch = async (path) => {
		if (path === '/api/admin/state') {
			return new Response(JSON.stringify({
				ok: true, node: { claimed: true, disabled: false, allowPlainReports: false },
				notifyUrl: 'https://ntfy.sh/existing', brand: {}, tags: [], reports: [], serverKeyFingerprint: 'fp'
			}), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}
		return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
	};
	const m = await import('../client/js/util.admin.js');
	const rootEl = new El('div');
	const body = new El('div');
	body.id = 'admin-body';
	rootEl.appendChild(body);
	await m.bindAdminPanel(rootEl, OWNER);
	assert.equal(body.children.length, 5, '4.3.22: guide, stickers, alerts, account, more options');
	assert.ok(body.children[0].className.includes('admin-quickstart'), 'quickstart is first');
	const notify = body.querySelector('#admin-notify-block');
	assert.ok(notify, 'notify block rendered');
	assert.equal(notify.querySelector('#admin-notify-url').value, 'https://ntfy.sh/existing');
	assert.ok(notify.querySelectorAll('nfc-copy-btn').length >= 2, 'save and test buttons');
	const advanced = body.children[4];
	assert.equal(advanced.tagName, 'DETAILS');
	assert.equal(advanced.children[0].tagName, 'SUMMARY');
	assert.ok(advanced.children[0].textContent.length > 0, 'summary is the first child and holds the title');
});

console.log('\n4.3.19 online members');

await test('online member list includes yourself without breaking online count', () => {
	const room = read('client/js/room.js');
	assert.match(room, /rd\.userList = list\.slice\(\)/);
	assert.match(room, /rd\.userList\.push\(\{ clientId: selfId, username: rd\.myUserName/);
	const ui = read('client/js/ui.js');
	assert.match(ui, /if \(me\) userListEl\.appendChild\(createUserItem\(me, true\)\)/);
	assert.match(ui, /onlineCount \+= 1/, 'header guard stays harmless');
});

console.log(`\nharden419 tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
