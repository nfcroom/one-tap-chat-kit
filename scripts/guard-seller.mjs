#!/usr/bin/env node
// Seller-trace guard (plan V1.5, N-01).
//
// Iron rule 1: nothing in what a buyer receives may point back to the seller.
// This searches the build output and the shipped sources for the seller's names
// and for the kinds of things that identify a person even when you did not think
// of them: an account-specific *.workers.dev address, a real e-mail address, a
// GitHub account/repository path.
//
// The list of seller names is NOT kept in this repository (a list of the seller's
// names would be a seller trace itself). Give it at run time:
//
//   SELLER_STRINGS="name1,name2,my-old-repo"  npm run guard:seller
//   SELLER_STRINGS_FILE=/path/to/list.txt     npm run guard:seller     (one per line)
//
// Without a list only the generic checks run, and the guard says so. Add
// --require-list (or set REQUIRE_SELLER_LIST=1 in CI) to make a missing list an error.
// --git also checks commit authors, committers, remotes and tags of a repository
// whose history will be public (Cloudflare copies that history into the buyer's account).
//
// Exit code: 0 clean, 1 findings, 2 the guard itself could not run.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// What a buyer gets: the Worker, the built page, the sources the page is built
// from, the manuals and templates, the setup page (site/) and the workflow
// (.github/). Not: tests (they quote bad examples on purpose), node_modules and lock
// files. The setup page and the workflow carry no account name of their own (4.3.28);
// the one repository the buyer is sent to is the one the seller put in site/config.js,
// and that single declared name is the only GitHub path the generic check lets through
// (it is still caught if it is on the seller list).
export const DEFAULT_SCOPE = [
	'dist', 'worker', 'client', 'README.md', 'MANUAL-ZH.md', 'MANUAL-EN.md', 'docs',
	'LICENSE', 'package.json', 'wrangler.toml', 'deploy.cmd', 'vite.config.js',
	'site', '.github'
];

// The repository named in site/config.js (deployRepo: 'user/repo'), lower-cased, or ''.
export function declaredRepo(root) {
	try {
		const cfg = fs.readFileSync(path.join(root, 'site', 'config.js'), 'utf8');
		const m = cfg.match(/deployRepo:\s*'([^']*)'/);
		return m ? m[1].trim().toLowerCase() : '';
	} catch (e) { return ''; }
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.wrangler']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.zip', '.gz', '.pdf', '.mp3', '.mp4', '.wasm']);
const MAX_BYTES = 8 * 1024 * 1024;

// Third-party credits that their licences require (library headers in the built
// bundle, the upstream project this fork credits). They name other people, not the
// seller. Anything NOT on this list is reported, so a new dependency with a header
// is looked at once and then added here on purpose.
const THIRD_PARTY = [
	'github.com/emn178/js-sha256', 'emn178@gmail.com', 'github.com/cure53/dompurify',
	'github.com/babel/babel', 'github.com/shuaiplus/nodecrypt'
];

// Placeholders that are examples, not traces.
const PLACEHOLDER_HOST = /(^|[.-])(your|example|sample|placeholder|my)([.-]|$)/i;
const ALLOWED_EMAIL_DOMAIN = /@(example\.(com|org|net)|localhost|test|invalid)$/i;
const ALLOWED_GITHUB_OWNERS = new Set(['cloudflare', 'sponsors', 'features', 'apps', 'marketplace', 'orgs', 'settings', 'login', 'signup', 'join', 'new']);

export function parseStrings(text) {
	return String(text || '').split(/[\n,]/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
}

export function loadSellerStrings(env = process.env) {
	let out = [];
	if (env.SELLER_STRINGS) out = out.concat(parseStrings(env.SELLER_STRINGS));
	if (env.SELLER_STRINGS_FILE) out = out.concat(parseStrings(fs.readFileSync(env.SELLER_STRINGS_FILE, 'utf8')));
	return [...new Set(out)];
}

function* walk(root, rel) {
	const abs = path.join(root, rel);
	let st;
	try { st = fs.statSync(abs); } catch (e) { return; }
	if (st.isDirectory()) {
		for (const name of fs.readdirSync(abs)) {
			if (SKIP_DIRS.has(name)) continue;
			yield* walk(root, path.join(rel, name));
		}
	} else if (st.isFile()) {
		// Report paths with '/' on every platform: findings are compared and
		// printed as repository-relative paths, so Windows separators would
		// break both the tests and the reports.
		yield rel.split(path.sep).join('/');
	}
}

const compact = (s) => s.toLowerCase().replace(/[\s_.\-]+/g, '');

// A seller string matches as written, in any case. A string written WITH A SPACE
// ("Acme Shop") also matches with the separators dropped or changed ("acme-shop",
// "AcmeShop"), because a two-word name is spelled many ways. A string without a
// space matches literally only: ignoring separators there would turn the product's
// own wording ("nfc-room-v4" in a key-derivation label, "One-Tap Chat Kit" as a
// title) into false hits. List a variant explicitly if you want it caught.
function sellerHits(text, strings) {
	const hits = [];
	const lower = text.toLowerCase();
	let flat = null;
	for (const s of strings) {
		if (lower.includes(s.toLowerCase())) { hits.push(s); continue; }
		if (/\s/.test(s)) {
			const sc = compact(s);
			if (sc.length >= 5) {
				if (flat === null) flat = compact(text);
				if (flat.includes(sc)) hits.push(s);
			}
		}
	}
	return hits;
}

function genericHits(text, declared = '') {
	const hits = [];
	for (const m of text.matchAll(/\b([a-z0-9][a-z0-9-]*)\.([a-z0-9][a-z0-9-]*)\.workers\.dev\b/gi)) {
		if (!PLACEHOLDER_HOST.test(m[1]) && !PLACEHOLDER_HOST.test(m[2])) hits.push({ kind: 'workers.dev account address', match: m[0] });
	}
	for (const m of text.matchAll(/[A-Za-z0-9._%+-]{2,}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g)) {
		if (!ALLOWED_EMAIL_DOMAIN.test(m[0])) hits.push({ kind: 'e-mail address', match: m[0] });
	}
	for (const m of text.matchAll(/github\.com\/([A-Za-z0-9_.-]+)(?:\/([A-Za-z0-9_.-]+))?/gi)) {
		const owner = m[1].toLowerCase();
		if (declared && owner + '/' + String(m[2] || '').toLowerCase() === declared) continue;
		if (!ALLOWED_GITHUB_OWNERS.has(owner) && !PLACEHOLDER_HOST.test(owner)) hits.push({ kind: 'GitHub account or repository', match: m[0] });
	}
	return hits.filter((h) => !THIRD_PARTY.includes(h.match.toLowerCase()));
}

export function scanTree({ root, scope = DEFAULT_SCOPE, strings = [] }) {
	const findings = [];
	let scanned = 0;
	const declared = declaredRepo(root);
	for (const entry of scope) {
		for (const rel of walk(root, entry)) {
			const ext = path.extname(rel).toLowerCase();
			// A file *name* is also a trace.
			for (const s of sellerHits(rel, strings)) findings.push({ file: rel, line: 0, kind: 'seller string in file name', match: s });
			if (BINARY_EXT.has(ext)) continue;
			const abs = path.join(root, rel);
			if (fs.statSync(abs).size > MAX_BYTES) { findings.push({ file: rel, line: 0, kind: 'file too large to scan', match: '' }); continue; }
			const text = fs.readFileSync(abs, 'utf8');
			scanned++;
			const lines = text.split('\n');
			// Minified bundles are one long line: scan in slices so the report can still point near it.
			lines.forEach((line, i) => {
				const chunks = line.length > 4000 ? line.match(/[\s\S]{1,4000}/g) : [line];
				for (const chunk of chunks) {
					for (const s of sellerHits(chunk, strings)) findings.push({ file: rel, line: i + 1, kind: 'seller string', match: s });
					for (const g of genericHits(chunk, declared)) findings.push({ file: rel, line: i + 1, kind: g.kind, match: g.match });
				}
			});
		}
	}
	return { findings, scanned };
}

export function scanGit({ root, strings = [] }) {
	if (!fs.existsSync(path.join(root, '.git'))) return { skipped: true, findings: [], identities: [] };
	const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	const identities = new Set();
	const findings = [];
	let log = '';
	try { log = git('log', '--all', '--format=%an <%ae>%n%cn <%ce>%n%s'); } catch (e) { return { skipped: true, findings: [], identities: [], reason: 'git log failed' }; }
	const lines = log.split('\n');
	for (let i = 0; i < lines.length; i += 3) {
		if (lines[i]) identities.add(lines[i]);
		if (lines[i + 1]) identities.add(lines[i + 1]);
	}
	let remotes = '', tags = '';
	try { remotes = git('remote', '-v'); } catch (e) { /* no remotes */ }
	try { tags = git('tag', '-l'); } catch (e) { /* no tags */ }
	const text = [log, remotes, tags].join('\n');
	for (const s of sellerHits(text, strings)) findings.push({ file: '(git history, remotes, tags)', line: 0, kind: 'seller string in git data', match: s });
	return { skipped: false, findings, identities: [...identities] };
}

function main() {
	const argv = process.argv.slice(2);
	const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
	const root = path.resolve(arg('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
	let strings;
	try { strings = loadSellerStrings(); } catch (e) { console.error('guard-seller: cannot read the seller list: ' + e.message); process.exit(2); }
	const requireList = argv.includes('--require-list') || process.env.REQUIRE_SELLER_LIST === '1';
	if (!strings.length) {
		const msg = 'guard-seller: no seller list given (SELLER_STRINGS / SELLER_STRINGS_FILE); only the generic checks ran.';
		if (requireList) { console.error(msg + ' A list is required here.'); process.exit(2); }
		console.warn('WARNING: ' + msg);
	}
	if (!fs.existsSync(path.join(root, 'dist'))) console.warn('WARNING: dist/ is missing; run "npm run build" first so the build output is checked too.');
	const { findings, scanned } = scanTree({ root, strings });
	let identities = [];
	if (argv.includes('--git')) {
		const g = scanGit({ root, strings });
		if (g.skipped) console.warn('WARNING: --git given but no readable git repository at ' + root);
		findings.push(...g.findings);
		identities = g.identities;
	}
	console.log(`guard-seller: scanned ${scanned} files, ${strings.length} seller string(s).`);
	if (identities.length) { console.log('Commit identities in this history (all must be neutral):'); identities.forEach((x) => console.log('  ' + x)); }
	if (findings.length) {
		console.error(`\nFOUND ${findings.length} trace(s):`);
		for (const f of findings.slice(0, 200)) console.error(`  ${f.file}${f.line ? ':' + f.line : ''}  [${f.kind}]  ${f.match}`);
		process.exit(1);
	}
	console.log('guard-seller: clean.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
