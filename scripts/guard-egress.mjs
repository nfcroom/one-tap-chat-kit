#!/usr/bin/env node
// Outbound-request guard (plan V1.5, N-02).
//
// Iron rule 3: the node has no running dependency on the seller: no activation,
// telemetry, update check or central alert. Searching the source for "https://"
// cannot prove that (an example in a comment is not a request, an address built
// from pieces is not found, and a commented-out wss://crypt.works line would be a
// false alarm), so this opens the real pages in a real browser and records every
// request the browser makes. Only the node's own origin is allowed, WebSocket
// included.
//
// It needs a running node and Chrome. Neither is part of "npm test":
//
//   npm i --no-save puppeteer-core
//   npx wrangler dev --port 8787 --local          # in another terminal, a fresh node
//   BASE_URL=http://localhost:8787 CHROME_PATH=/usr/bin/google-chrome npm run guard:egress
//
// The guard claims the node itself if nobody has (fresh local node) and creates a
// throw-away tag, so it can drive the owner pages too. Use a throw-away node, not
// your real one: it creates a tag and leaves it.
//
// Exit code: 0 only same-origin requests, 1 something else was requested, 2 the
// guard could not run.

const BASE = (process.env.BASE_URL || 'http://localhost:8787').replace(/\/+$/, '');
const CHROME = process.env.CHROME_PATH || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch (e) {
	console.error('guard-egress: puppeteer-core is not installed. Run: npm i --no-save puppeteer-core');
	process.exit(2);
}
if (!CHROME) { console.error('guard-egress: set CHROME_PATH to a Chrome/Chromium executable.'); process.exit(2); }

const origin = new URL(BASE).origin;
const wsOrigin = origin.replace(/^http/, 'ws');
const isOwn = (u) => {
	if (/^(data|blob|about):/i.test(u)) return true;       // in-page, never leaves the browser
	try { const x = new URL(u); return x.origin === origin || x.origin === wsOrigin; } catch (e) { return false; }
};

async function api(path, method, body, secret) {
	const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(secret ? { 'x-owner-secret': secret } : {}) }, body: body ? JSON.stringify(body) : undefined });
	return { status: res.status, json: await res.json().catch(() => ({})) };
}

// A throw-away node: claim it (a fresh local node is unclaimed) and make one tag.
let secret = process.env.OWNER_SECRET || '';
if (!secret) {
	const claim = await api('/api/claim', 'POST', {});
	if (claim.json && claim.json.ownerSecret) secret = claim.json.ownerSecret;
	else { console.error('guard-egress: the node is already claimed. Pass OWNER_SECRET, or use a fresh node.'); process.exit(2); }
}
const tagId = 'EGRESS' + Math.random().toString(36).slice(2, 8).toUpperCase();
const made = await api('/api/admin/tag', 'POST', { id: tagId, label: 'egress', mode: 'fixed', validDays: 0 }, secret);
if (made.status !== 200) { console.error('guard-egress: could not create the test tag (' + made.status + ').'); process.exit(2); }
const tagLink = `${BASE}/#t=${tagId}&k=abcdefghijklmnopqrstuvwx&v=1`;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const seen = new Map();   // url -> pages that asked for it
// The page's Content-Security-Policy already refuses most outside requests, and a
// refused request never reaches the network, so "no request seen" is not enough: a
// blocked attempt means the code tried, and is reported as well.
function noteSeen(u, who) { if (!seen.has(u)) seen.set(u, new Set()); seen.get(u).add(who); }
function watch(page, name) {
	page.on('request', (req) => noteSeen(req.url(), name));
	page.on('console', (m) => { const t = m.text(); if (t.startsWith('__CSPV__')) { const [uri, dir] = t.slice(8).split('|'); noteSeen(uri, name + ` (blocked by CSP ${dir})`); } });
	return page.createCDPSession().then(async (cdp) => {
		await cdp.send('Network.enable');
		cdp.on('Network.webSocketCreated', (e) => noteSeen(e.url, name + ' (WebSocket)'));
	});
}
async function visit(name, url, { owner = false, afterLoad } = {}) {
	const ctx = await browser.createBrowserContext();
	const page = await ctx.newPage();
	await page.setViewport({ width: 1100, height: 800 });
	if (owner) await page.evaluateOnNewDocument((s) => { try { localStorage.setItem('nfc_owner_node', s); } catch (e) { /* ignore */ } }, secret);
	await page.evaluateOnNewDocument(() => {
		document.addEventListener('securitypolicyviolation', (e) => console.log('__CSPV__' + e.blockedURI + '|' + e.violatedDirective));
	});
	await watch(page, name);
	await page.goto(url, { waitUntil: 'domcontentloaded' });
	await sleep(4000);
	if (afterLoad) { try { await afterLoad(page); } catch (e) { console.warn(`  (${name}: ${e.message})`); } await sleep(2500); }
	await ctx.close();
}

await visit('visitor: entry page', BASE + '/');
await visit('visitor: tag link', tagLink);
await visit('owner: tag link', tagLink, { owner: true });
await visit('owner: Node Admin', tagLink, {
	owner: true,
	afterLoad: async (page) => {
		await page.click('#settings-btn');
		await sleep(800);
		const tab = await page.$('#settings-tab-admin');
		if (tab) { await tab.click(); await sleep(2500); } else console.warn('  (owner: Node Admin tab not found; the admin code was still loaded with the page)');
	}
});
await browser.close();

const outside = [...seen.entries()].filter(([u]) => !isOwn(u));
console.log(`guard-egress: ${seen.size} distinct request(s) across 4 pages against ${origin}.`);
if (outside.length) {
	console.error(`\nFOUND ${outside.length} request(s) to somewhere other than this node:`);
	for (const [u, pages] of outside) console.error(`  ${u}   <- ${[...pages].join(', ')}`);
	process.exit(1);
}
console.log('guard-egress: every request went to the node itself.');
