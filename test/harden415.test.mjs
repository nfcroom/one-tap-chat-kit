// 4.3.15: no personal or old-brand strings in the shipped tree, one repository name
// everywhere, the setup page never prints it, and two wording fixes stay fixed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
// Built from parts so this file never contains the strings it forbids.
const FORBIDDEN = [
	['he', 'nry', 'un', 'zhao'], ['un', 'zhao'], ['hila', 'ok'], ['bian', 'tie'], ['nta', 'gio'], ['变', '贴']
].map((p) => p.join(''));
const SKIP_DIRS = new Set(['node_modules', '.wrangler', 'v4313', '.git']);
const TEXT = /\.(js|mjs|css|html|md|json|toml|yml|yaml|cmd|txt|example|svg)$/i;

function walk(dir, out = []) {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(e.name)) continue;
		const p = path.join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else if (TEXT.test(e.name) || e.name.startsWith('.')) out.push(p);
	}
	return out;
}

let passed = 0, failed = 0;
async function test(name, fn) {
	try { await fn(); passed++; console.log('  PASS ' + name); }
	catch (e) { failed++; console.log('  FAIL ' + name + '  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}

console.log('\n4.3.15 publisher-neutral tree');

await test('no personal handle or old brand string anywhere in the shipped tree (source, docs, CI, dist)', () => {
	const files = walk(root);
	assert.ok(files.length > 60, 'walked too few files: ' + files.length);
	const hits = [];
	for (const f of files) {
		const s = fs.readFileSync(f, 'utf8').toLowerCase();
		for (const w of FORBIDDEN) if (s.includes(w.toLowerCase())) hits.push(path.relative(root, f) + ' → ' + w.length + ' chars');
	}
	assert.deepEqual(hits, []);
});

await test('repository name lives in one place: site/config.js (empty, or owner/repo with a matching portable link); the workflow names no account', () => {
	const cfg = read('site/config.js');
	const repo = (cfg.match(/deployRepo:\s*'([^']*)'/) || [null, null])[1];
	assert.notEqual(repo, null, 'deployRepo key must exist');
	const link = (cfg.match(/portableUrl:\s*'([^']*)'/) || [null, null])[1];
	assert.notEqual(link, null, 'portableUrl key must exist');
	const wf = read('.github/workflows/portable-bundle.yml');
	assert.ok(!/UPSTREAM:\s*\S+\/\S+/.test(wf), 'workflow must not hold a repository name');
	assert.ok(wf.includes('vars.PORTABLE_UPSTREAM == github.repository'), 'workflow repository gate must read the PORTABLE_UPSTREAM variable');
	assert.ok(!/github\.repository == '/.test(wf), 'workflow must not compare against a literal repository');
	if (repo === '') { assert.equal(link, '', 'portableUrl must be empty while deployRepo is empty'); return; }
	assert.match(repo, /^[a-z0-9-]+\/[a-z0-9._-]+$/i, 'deployRepo must be owner/repo');
	const version = JSON.parse(read('package.json')).version;
	if (link === '') return;
	// A Release must exist before config.js points at it. Never require the link
	// to match the in-development package.json version — doing so caused three
	// 404s on the live setup page. It must be a well-formed asset of this repo
	// for a version that is not in the future.
	const m = link.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/v(\d+\.\d+\.\d+)\/nfc-tap-chat-v(\d+\.\d+\.\d+)\.zip$/);
	assert.ok(m, 'portableUrl must be a versioned nfc-tap-chat asset URL: ' + link);
	assert.equal(m[1] + '/' + m[2], repo, 'portableUrl repository');
	assert.equal(m[3], m[4], 'portableUrl tag and asset version must match');
	// Ignore an optional build suffix (e.g. 4.3.21-2) when comparing core versions.
	const core = (v) => v.replace(/-.*$/, '');
	const cmp = (a, b) => core(a).split('.').map(Number).reduce((acc, n, i) => acc * 1000 + n, 0) <= core(b).split('.').map(Number).reduce((acc, n, i) => acc * 1000 + n, 0);
	assert.ok(cmp(m[3], version), 'portableUrl must not point to a future version: ' + m[3] + ' > ' + version);
});

await test('the setup page never prints the repository name; the note only explains the copy', () => {
	const site = read('site/index.html');
	const body = site.slice(site.indexOf('function updateDeployNote'), site.indexOf("var portable = (cfg.portableUrl"));
	assert.ok(body.length > 200, 'function not found');
	assert.ok(!/\brepo\b/.test(body.replace(/yourname\/your-repo/g, '').replace(/public repository/g, '')), 'note must not use the repo name');
	assert.ok(!/github\.com\//.test(body), 'note must not print a github.com address');
	assert.match(body, /你自己的 GitHub 账号/);
	assert.match(body, /your own GitHub account/);
});

await test('README describes the real RSA identity: generated once, stored, stable', () => {
	const readme = read('README.md');
	assert.ok(!/rotated in memory/i.test(readme));
	assert.match(readme, /generated once and stored in the node's Durable\s+Object/);
	assert.ok(/storage\.get\('rsaKeyPair'\)/.test(read('worker/index.js')) && /storage\.put\('rsaKeyPair'/.test(read('worker/index.js')), 'worker must really persist the key');
});

await test('no "no monthly bill" / 零月费 promise on the setup page; the free-plan limit is stated', () => {
	const site = read('site/index.html');
	assert.ok(!/no monthly bill/i.test(site));
	assert.ok(!/零月费/.test(site));
	assert.match(site, /free plan within its usage limits/);
	assert.match(site, /免费套餐的用量额度/);
});

await test('NodeCrypt ISC notice is kept intact', () => {
	const lic = read('LICENSE');
	assert.match(lic, /ISC License/);
	assert.match(lic, /Copyright \(c\) 2024, NodeCrypt/);
});

console.log(`\nharden415 tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
