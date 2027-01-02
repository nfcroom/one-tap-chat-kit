// 4.3.27 — the delivery guards (plan V1.5, N-01 / N-02) are code too: this checks
// that they catch what they claim to catch, and that the shipped tree passes them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanTree, scanGit, parseStrings, DEFAULT_SCOPE, declaredRepo } from '../scripts/guard-seller.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.error('  FAIL ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
function fixture(files) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
	for (const [rel, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), text);
	}
	return dir;
}
const scan = (files, strings = []) => scanTree({ root: fixture(files), scope: ['dist', 'worker', 'README.md'], strings }).findings;

console.log('\nv4.3.27 delivery guards');

await test('N-01: a seller name is found in any case, in built output, sources and docs, with its line', () => {
	const f = scan({ 'dist/a.js': 'var a=1;\nvar u="https://x.test/AcmeShop";', 'README.md': 'made by ACMESHOP', 'worker/i.js': 'ok' }, ['acmeshop']);
	assert.deepEqual(f.map((x) => `${x.file}:${x.line}`).sort(), ['README.md:1', 'dist/a.js:2']);
});

await test('N-01: a two-word name matches its other spellings; a one-word name matches literally only', () => {
	const f = scan({ 'README.md': 'Acme Shop\nacme-shop\nAcmeShop\nnfc-room-v4|\n' }, ['Acme Shop', 'nfcroom']);
	assert.equal(f.filter((x) => x.match === 'Acme Shop').length, 3);
	assert.equal(f.filter((x) => x.match === 'nfcroom').length, 0, 'a one-word name does not match "nfc-room-v4"');
});

await test('N-01: a seller name in a file NAME is found', () => {
	const f = scan({ 'dist/acmeshop-logo.txt': 'x' }, ['acmeshop']);
	assert.equal(f.length, 1); assert.equal(f[0].kind, 'seller string in file name');
});

await test('N-01: generic traces are found with no list: account workers.dev address, real e-mail, GitHub account', () => {
	const f = scan({ 'README.md': 'open https://mynode.jane-doe.workers.dev\nmail jane@gmail.com\nsee github.com/janedoe/secret-repo' });
	assert.deepEqual(f.map((x) => x.kind).sort(), ['GitHub account or repository', 'e-mail address', 'workers.dev account address']);
});

await test('N-01: placeholders and the credits a licence requires are not reported', () => {
	const f = scan({ 'README.md': 'https://your-node.your-subdomain.workers.dev and me@example.com and nfc-tap-chat.example-owner.workers.dev\nBased on github.com/shuaiplus/NodeCrypt' });
	assert.deepEqual(f, []);
});

await test('N-01: the list is parsed from commas, lines and ignores comments', () => {
	assert.deepEqual(parseStrings('a, b\n# note\n c \n\n'), ['a', 'b', 'c']);
});

await test('N-01: the tree that ships passes the generic checks (needs dist/ — run npm run build first)', () => {
	if (!fs.existsSync(path.join(ROOT, 'dist'))) { console.log('    (dist/ missing: build output not checked here)'); }
	const { findings, scanned } = scanTree({ root: ROOT, scope: DEFAULT_SCOPE, strings: [] });
	assert.ok(scanned > 20, 'scanned ' + scanned + ' files');
	assert.deepEqual(findings, []);
});

await test('N-01 / history: commit authors and remotes are checked for seller names', () => {
	try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch (e) { console.log('    (git not available: skipped)'); return; }
	const dir = fixture({ 'a.txt': 'x' });
	const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
	git('init', '-q'); git('add', '.');
	git('-c', 'user.name=Jane Doe', '-c', 'user.email=jane@acmeshop.test', 'commit', '-q', '-m', 'first');
	const bad = scanGit({ root: dir, strings: ['acmeshop'] });
	assert.equal(bad.skipped, false); assert.equal(bad.findings.length, 1); assert.ok(bad.identities.some((x) => x.includes('jane@acmeshop.test')));
	const dir2 = fixture({ 'a.txt': 'x' });
	const git2 = (...a) => execFileSync('git', ['-C', dir2, ...a], { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
	git2('init', '-q'); git2('add', '.');
	git2('-c', 'user.name=Release', '-c', 'user.email=release@users.noreply.invalid', 'commit', '-q', '-m', 'first');
	assert.equal(scanGit({ root: dir2, strings: ['acmeshop'] }).findings.length, 0);
	assert.equal(scanGit({ root: fixture({ 'a.txt': 'x' }), strings: [] }).skipped, true, 'no repository: skipped, not an error');
});

// ---- N-02: static complements to the browser guard (scripts/guard-egress.mjs) ----------
await test('N-02: the Worker makes outbound requests from exactly two places (alert and abuse-report webhooks)', () => {
	const src = fs.readFileSync(path.join(ROOT, 'worker/index.js'), 'utf8')
		.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
	// bare fetch( calls: not stub.fetch / ASSETS.fetch (inside the platform) and not the "async fetch(" method definitions (the two Worker entry points)
	const calls = [...src.matchAll(/(?<![.\w])(?<!async\s)fetch\(/g)].length;
	assert.equal(calls, 2, 'The Worker has ' + calls + ' outbound fetch() call sites, expected 2. A new one must be reviewed against iron rule 3 (no seller dependency) and added here on purpose.');
	for (const f of fs.readdirSync(path.join(ROOT, 'worker'))) {
		if (f === 'index.js' || !f.endsWith('.js')) continue;
		assert.ok(!/(?<![.\w])(?<!async\s)fetch\(/.test(fs.readFileSync(path.join(ROOT, 'worker', f), 'utf8')), f + ' makes a request');
	}
});

await test('N-02: the browser code only fetches relative paths of its own node', () => {
	const dir = path.join(ROOT, 'client/js');
	const bad = [];
	for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
		const src = fs.readFileSync(path.join(dir, f), 'utf8');
		for (const m of src.matchAll(/(^|[^.\w])fetch\(\s*(['"`])([^'"`]*)\2/g)) {
			if (!/^(\.\/|\/(?!\/))/.test(m[3])) bad.push(f + ': ' + m[3]);
		}
	}
	assert.deepEqual(bad, [], 'Only the browser guard (npm run guard:egress) is authoritative; this catches the plain mistakes early.');
});

console.log('\nv4.3.28 no account name built into the setup page or the workflow');

const siteScan = (files, strings = []) => scanTree({ root: fixture(files), scope: DEFAULT_SCOPE, strings }).findings;

await test('4.3.28: the guard now covers site/ and .github/, and lets through only the repository declared in site/config.js', () => {
	assert.ok(DEFAULT_SCOPE.includes('site') && DEFAULT_SCOPE.includes('.github'));
	const cfg = "window.SITE_CONFIG = { deployRepo: 'Some-Org/some-repo' };";
	const ok = siteScan({ 'site/config.js': cfg, 'site/index.html': '<a href="https://github.com/some-org/Some-Repo/blob/main/X.md">x</a>' });
	assert.deepEqual(ok, [], 'the declared repository is allowed, in any case');
	const bad = siteScan({ 'site/config.js': cfg, 'site/index.html': '<a href="https://github.com/other-org/other-repo">x</a>', '.github/workflows/w.yml': 'if: github.com/third/thing' });
	assert.deepEqual(bad.map((x) => x.file).sort(), ['.github/workflows/w.yml', 'site/index.html']);
	assert.equal(declaredRepo(fixture({ 'site/config.js': "deployRepo: ''" })), '');
});

await test('4.3.28: the declared repository is no way around the seller list', () => {
	const f = siteScan({ 'site/config.js': "deployRepo: 'acmeshop/kit'", 'site/index.html': 'https://github.com/acmeshop/kit' }, ['acmeshop']);
	assert.ok(f.some((x) => x.kind === 'seller string' && x.file === 'site/index.html'), 'a listed name is still reported');
});

await test('4.3.28: the shipped setup page and workflow contain no GitHub account path, config ships empty', () => {
	const cfg = fs.readFileSync(path.join(ROOT, 'site/config.js'), 'utf8');
	assert.match(cfg, /deployRepo:\s*''/);
	assert.match(cfg, /portableUrl:\s*''/);
	for (const rel of ['site/index.html', '.github/workflows/portable-bundle.yml']) {
		const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
		assert.deepEqual([...text.matchAll(/github\.com\/[A-Za-z0-9_.-]+/g)].map((m) => m[0]).filter((x) => !/github\.com\/(cloudflare|sponsors)/i.test(x)), [], rel + ' names a GitHub account');
	}
});

await test('4.3.28: manual links on the setup page are filled from config.js, and inert when it is empty', () => {
	const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
	const fn = html.match(/function cleanRepo[\s\S]*?function fillRepo\(html\) \{[\s\S]*?\n  \}/)[0];
	const make = (repo) => new Function('cfg', fn + '; return fillRepo;')({ deployRepo: repo });
	const sample = '<a href="{{repo}}/blob/main/MANUAL-EN.md#x">g</a> and <a href=\'{{repo}}/blob/main/MANUAL-ZH.md#y\'>h</a>';
	assert.equal(make('me/kit')(sample), '<a href="https://github.com/me/kit/blob/main/MANUAL-EN.md#x">g</a> and <a href=\'https://github.com/me/kit/blob/main/MANUAL-ZH.md#y\'>h</a>');
	assert.equal(make('')(sample), '<a href="#">g</a> and <a href=\'#\'>h</a>');
	assert.ok(!html.includes('{{repo}}/blob/main/') || html.includes('fillRepo(dict[k])'), 'dictionary strings go through fillRepo');
});

await test('4.3.28: the bundle workflow runs only where PORTABLE_UPSTREAM names this repository, and says how to set it', () => {
	const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/portable-bundle.yml'), 'utf8');
	assert.match(wf, /if: vars\.PORTABLE_UPSTREAM != '' && vars\.PORTABLE_UPSTREAM == github\.repository && !github\.event\.repository\.fork/);
	assert.match(wf, /ONE-TIME SETUP/);
	assert.ok(!/UPSTREAM:\s*\S+\/\S+/.test(wf));
});

await test('N-01: findings report slash-separated paths on every platform', () => {
	const f = scan({ 'dist/sub/a.js': 'acmeshop' }, ['acmeshop']);
	assert.deepEqual(f.map((x) => `${x.file}:${x.line}`), ['dist/sub/a.js:1']);
	assert.ok(f.every((x) => !x.file.includes('\\')), 'no backslashes in reported paths');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('ALL PASS: v4.3.27 / v4.3.28 delivery guards');
