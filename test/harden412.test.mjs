// 4.3.12 hardening: no weak randomness, atomic connection admission, exact validity window.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isDayIndexValid, validPeriods, currentDayIndex } from '../worker/config.js';
import { randomNonce, randomBytes } from '../client/js/util.aead.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('  PASS ' + name); };
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

t('random bytes come from the platform generator', () => {
	assert.equal(randomNonce().length, 12);
	assert.notDeepEqual(randomBytes(32), randomBytes(32));
});
t('no secure random source -> encryption helpers refuse instead of using Math.random', () => {
	const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
	Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
	try {
		assert.throws(() => randomNonce(), /Secure random/);
		assert.throws(() => randomBytes(16), /Secure random/);
	} finally { Object.defineProperty(globalThis, 'crypto', saved); }
	assert.equal(/Math\.random/.test(read('client/js/util.aead.js').replace(/\/\/.*$/gm, '')), false);
});

// A rotation that is a multiple of a day or longer counts periods; shorter ones count days.
const tag = (rotationHours, validDays) => ({ mode: 'daily', rotationHours, validDays, tzOffsetMinutes: 0, rotateHour: 0 });
t('daily and weekly behave exactly as before', () => {
	assert.equal(validPeriods(tag(24, 1), 1), 1);
	assert.equal(validPeriods(tag(24, 7), 7), 7);
	assert.equal(validPeriods(tag(168, 1), 1), 1);
	assert.equal(validPeriods(tag(48, 3), 3), 3);
});
t('divisors of 24 are exact', () => {
	for (const h of [1, 2, 3, 4, 6, 8, 12]) for (const d of [1, 2, 7]) assert.equal(validPeriods(tag(h, d), d), (24 / h) * d, h + 'h x ' + d);
});
t('non-divisors round UP so a room never vanishes early (7 h, 1 day = 4 rooms = 28 h)', () => {
	assert.equal(validPeriods(tag(7, 1), 1), 4);
	assert.equal(validPeriods(tag(5, 1), 1), 5);
	assert.equal(validPeriods(tag(11, 1), 1), 3);
});
t('never stricter than 4.3.11 for any rotation / day combination', () => {
	for (let h = 1; h <= 23; h++) for (let d = 1; d <= 60; d++) {
		const legacy = d * Math.max(1, Math.round(24 / h));
		assert.ok(validPeriods(tag(h, d), d) >= legacy, `${h}h x ${d}`);
	}
	for (const h of [24, 36, 48, 72, 168, 720]) for (let d = 1; d <= 30; d++) assert.equal(validPeriods(tag(h, d), d), d);
});
t('window check uses it: 7 h rotation, validDays=1', () => {
	const tg = tag(7, 1);
	const now = Date.UTC(2026, 5, 10, 12);
	const cur = currentDayIndex(tg, now);
	assert.ok(isDayIndexValid(tg, cur - 3, now));
	assert.equal(isDayIndexValid(tg, cur - 4, now), false);
});
t('validDays=0 and fixed tags are untouched', () => {
	const now = Date.now();
	assert.ok(isDayIndexValid(tag(7, 0), currentDayIndex(tag(7, 0), now) - 5000, now));
	assert.ok(isDayIndexValid({ mode: 'fixed' }, null, now));
});

// Admission is reserved in the same synchronous step as the check.
t('connection admission reserves its slot before the first await', () => {
	const src = read('worker/index.js');
	const f = src.slice(src.indexOf('Reserve the slot'), src.indexOf('return new Response(null, { status: 101'));
	const check = f.indexOf('Too many connections');
	const reserve = f.indexOf('this.pendingTotal += 1');
	const start = f.indexOf('this.handleSession(');
	assert.ok(check > 0 && reserve > check && start > reserve);
	assert.equal(/\bawait\b/.test(f.replace(/\/\/.*$/gm, '')), false, 'no await between check and reservation');
});
t('every exit from handleSession releases the reservation exactly once', () => {
	const src = read('worker/index.js');
	const body = src.slice(src.indexOf('async handleSession('), src.indexOf('logEvent(\'sending-public-key\''));
	const rel = (body.match(/release\(\)/g) || []).length;
	const rets = (body.match(/\breturn;/g) || []).length;
	assert.equal(rel, rets + 1, 'one release per early return plus the success path: ' + rel + ' vs ' + rets);
});
t('wrangler --var uses NAME:value (NAME=value would create a variable literally named "NAME=value")', () => {
	for (const f of ['deploy.cmd', 'MANUAL-EN.md', 'README.md']) {
		const txt = read(f);
		assert.ok(!/--var\s+"[A-Z_]+=/.test(txt), f + ' uses --var "NAME=value"');
	}
	// The optional named-person path, when shown, must use the colon form.
	assert.ok(!/--var\s+"CLAIM_TOKEN=/.test(read('MANUAL-EN.md')));
});
t('default deploy paths need no claim token; the optional token stays documented', () => {
	// The zero-input deployer publishes without passing any variable.
	const cmd = read('deploy.cmd');
	assert.match(cmd, /wrangler deploy --keep-vars/);
	assert.ok(!/--var\s+"CLAIM_TOKEN/.test(cmd), 'deploy.cmd must not pass a claim token');
	assert.ok(!/CLAIM_FILE|claim-token\.txt|claim-link\.txt/.test(cmd), 'deploy.cmd must not write token files');
	// The plain hand-deploy command in the manual needs no token either.
	assert.match(read('MANUAL-EN.md'), /npm install && npm run build && npx wrangler deploy/);
	// The optional named-person path is still documented, with the colon form.
	assert.match(read('MANUAL-EN.md'), /--var "CLAIM_TOKEN:\$CLAIM_TOKEN"/);
});
t('docs describe reports and the fork path consistently', () => {
	const m = read('MANUAL-EN.md');
	assert.ok(!/so a report cannot contain any\./.test(m));
	assert.match(m, /Let reporters attach the exact text/);
	assert.ok(!/Fork the repository on GitHub\./.test(m));
	assert.ok(!/up to 25 MB and 100 files/.test(m));
});
console.log(`harden412 tests: ${n} passed`);
