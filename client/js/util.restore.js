// Owner recovery on a device that has nothing yet (new phone, cleared browser).
//
// The encrypted Owner backup holds the master seed and the owner secret. Until
// now "Restore from backup" lived inside the admin pane, which only exists once
// the device already is the owner, so a new phone could not reach it. This file
// makes the same restore reachable from the login page and from an owner link.

import { t } from './util.i18n.js';
import { showAlert } from './util.dialog.js';
import { readOwnerBackup } from './util.backup.js';
import { isValidMasterSeed, setMasterSeed, hasMasterSeed } from './util.seed.js';
import { isValidOwnerSecret, saveOwnerSecret, getOwnerSecret } from './util.roomkeys.js';
import { buildTagLink } from './util.tags.js';

// Decrypt a backup and install it on this device. Returns
//   { seed: true, owner: true }  everything restored and accepted by the node
//   { seed: true, owner: false } seed restored; the node no longer accepts that
//                                owner key (the node was reset), so tag links
//                                can be rebuilt but admin needs RESET_OWNER
// Throws when the file or passphrase is wrong.
export async function applyOwnerBackup(text, passphrase, fetchImpl) {
	const payload = await readOwnerBackup(text, passphrase);
	if (!isValidMasterSeed(payload.masterSeed)) throw new Error('bad_seed');
	if (!isValidOwnerSecret(payload.ownerSecret)) throw new Error('bad_owner');
	if (!setMasterSeed(payload.masterSeed)) throw new Error('save_failed');
	let accepted = true;
	try {
		const f = fetchImpl || fetch;
		const res = await f('/api/admin/state', { headers: { 'x-owner-secret': payload.ownerSecret }, cache: 'no-store' });
		accepted = res.status !== 401 && res.status !== 403;
	} catch (e) {
		accepted = true; // offline: keep it, the node will tell us later
	}
	if (accepted) saveOwnerSecret(payload.ownerSecret);
	try { localStorage.setItem('nfc_backup_done', '1'); } catch (e) {}
	return { seed: true, owner: accepted };
}

// Owner link: `#owner=<secret>` on its own. Saves the secret, drops the
// fragment, and tells the owner what is still missing (the seed).
export function readOwnerLink() {
	try {
		const h = window.location.hash || '';
		if (h.length < 2) return null;
		const params = new URLSearchParams(h.slice(1));
		if (params.get('room') || params.get('t') || params.get('claim')) return null;
		const v = (params.get('owner') || '').trim();
		return isValidOwnerSecret(v) ? v : null;
	} catch (e) {
		return null;
	}
}

export function buildOwnerLink(secret) {
	return window.location.origin + '/#owner=' + encodeURIComponent(secret);
}

const STYLE_ID = 'restore-dialog-styles';
function ensureStyles() {
	if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
	const s = document.createElement('style');
	s.id = STYLE_ID;
	s.textContent = `
		.restore-entry { display: block; margin: 14px auto 0; padding: 6px 10px; border: 0; background: transparent;
			color: var(--color-label-secondary, #6e6e73); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
		.restore-entry:hover { color: var(--color-accent, #007aff); }
		.owner-entry-bar { flex: 0 0 auto; text-align: center; padding: 2px 12px; }
		.owner-entry-bar .restore-entry { margin: 0; padding: 4px 8px; font-size: 12.5px; }
		.restore-dialog .restore-field { box-sizing: border-box; width: 100%; padding: 11px 12px; margin: 6px 0 10px; font: inherit; font-size: 14px;
			color: var(--sys-text, inherit); background: var(--sys-field-grouped, #f2f2f7); border: 1px solid transparent; border-radius: 10px; outline: 0; }
		.restore-dialog .restore-field:focus { border-color: var(--color-accent, #007aff); box-shadow: 0 0 0 3px var(--sys-ring, rgba(0,122,255,.2)); }
		.restore-dialog label { display: block; font-size: 12.5px; font-weight: 600; color: var(--sys-sub, #6c6c70); }
		.restore-dialog .restore-msg { min-height: 18px; margin: 0 0 8px; font-size: 13px; color: var(--sys-danger, #d92d20); }
	`;
	document.head.appendChild(s);
}

export function openRestoreDialog(opts = {}) {
	if (typeof document === 'undefined' || document.getElementById('restore-dialog')) return;
	ensureStyles();
	const overlay = document.createElement('div');
	overlay.id = 'restore-dialog';
	overlay.className = 'app-dialog-overlay show';
	overlay.style.zIndex = '2147482998';
	const panel = document.createElement('div');
	panel.className = 'app-dialog restore-dialog';
	panel.setAttribute('role', 'dialog');
	panel.setAttribute('aria-modal', 'true');
	panel.setAttribute('aria-labelledby', 'restore-title');
	panel.style.cssText = 'width:min(420px,calc(100vw - 32px));box-sizing:border-box;background:var(--color-surface,#fff);padding:20px;border-radius:16px;text-align:left;';
	const title = document.createElement('h2');
	title.id = 'restore-title';
	title.style.cssText = 'margin:0 0 6px;font-size:18px;letter-spacing:-.02em';
	title.textContent = t('restore.title', 'Restore owner access');
	const desc = document.createElement('p');
	desc.className = 'app-dialog-message';
	desc.style.cssText = 'margin:0 0 12px;padding:0;text-align:left';
	desc.textContent = opts.reason || t('restore.desc', 'Choose your encrypted Owner backup and type its passphrase. This device becomes your owner device again and can rebuild every tag link.');
	const fileLabel = document.createElement('label');
	fileLabel.textContent = t('restore.file', 'Backup file');
	fileLabel.htmlFor = 'restore-file';
	const file = document.createElement('input');
	file.type = 'file'; file.id = 'restore-file'; file.accept = '.json,application/json'; file.className = 'restore-field';
	const passLabel = document.createElement('label');
	passLabel.textContent = t('restore.pass', 'Backup passphrase');
	passLabel.htmlFor = 'restore-pass';
	const pass = document.createElement('input');
	pass.type = 'password'; pass.id = 'restore-pass'; pass.className = 'restore-field'; pass.autocomplete = 'off';
	const msg = document.createElement('p');
	msg.className = 'restore-msg';
	msg.setAttribute('role', 'alert');
	const go = document.createElement('button');
	go.type = 'button';
	go.className = 'app-dialog-btn app-dialog-btn-primary';
	go.textContent = t('restore.button', 'Restore');
	const cancel = document.createElement('button');
	cancel.type = 'button';
	cancel.className = 'app-dialog-btn app-dialog-btn-secondary';
	cancel.textContent = t('dialog.cancel', 'Cancel');
	const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
	const onKey = (e) => { if (e.key === 'Escape') close(); };
	document.addEventListener('keydown', onKey);
	cancel.onclick = close;
	overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
	go.onclick = async () => {
		msg.textContent = '';
		const chosen = file.files && file.files[0];
		if (!chosen || !pass.value) { msg.textContent = t('restore.failed', 'Could not restore that file. Check the file and the passphrase.'); return; }
		go.disabled = true;
		try {
			const r = await applyOwnerBackup(await chosen.text(), pass.value);
			close();
			await showAlert(r.owner
				? t('restore.ok', 'Owner access restored on this device.')
				: t('restore.seed_only', 'Your tag links are restored, but this node no longer accepts that owner key (it was reset). Use a new CLAIM_TOKEN together with RESET_OWNER to take the node back.'));
			// The reload below drops the page's memory, and a tag link's key is wiped from the
			// address bar as soon as it is read. A caller that came from a tag room can ask
			// for that visit to be remembered once (see stashTagVisit), so the owner lands
			// back in the same room instead of on the login page.
			if (typeof opts.beforeReload === 'function') { try { opts.beforeReload(); } catch (e2) { /* the reload still happens */ } }
			window.location.reload();
		} catch (e) {
			go.disabled = false;
			msg.textContent = t('restore.failed', 'Could not restore that file. Check the file and the passphrase.');
		}
	};
	const actions = document.createElement('div');
	actions.className = 'app-dialog-actions';
	actions.style.cssText = 'margin:8px -20px -20px;';
	actions.append(cancel, go);
	panel.append(title, desc, fileLabel, file, passLabel, pass, msg, actions);
	overlay.appendChild(panel);
	document.body.appendChild(overlay);
	file.focus();
}

// Login page entry. Shown only on a node that is already claimed, on a device
// that is not the owner yet. Guests who arrive through a tag link never see the
// login form, so this adds nothing to their path.
export async function mountRestoreEntry() {
	if (typeof document === 'undefined') return;
	if (document.getElementById('restore-entry')) return;
	if (isValidOwnerSecret(getOwnerSecret())) return;
	const form = document.getElementById('login-form');
	if (!form || !form.parentNode) return;
	let claimed = false;
	try {
		const res = await fetch('/api/status', { cache: 'no-store' });
		const data = await res.json();
		claimed = !!(data && data.claimed === true);
	} catch (e) {}
	if (!claimed || document.getElementById('restore-entry')) return;
	ensureStyles();
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.id = 'restore-entry';
	btn.className = 'restore-entry';
	btn.textContent = t('restore.entry', 'Node owner? Restore access');
	btn.onclick = () => openRestoreDialog();
	form.parentNode.insertBefore(btn, form.nextSibling);
}

// ---- Owner on a visitor page (plan V1.5) ------------------------------------
//
// The owner who taps their own tag with a browser that has no owner credential is
// joined as a visitor: no notes, nothing to tell them why. A small permanent line
// under the room title (only while the server says "you are not the owner") opens
// the same restore dialog the login page has.

const RESUME_KEY = 'nfc_resume_visit';
const RESUME_TTL_MS = 10 * 60 * 1000;
const RESUME_HASH = /^#t=[A-Za-z0-9_-]{4,24}&k=[A-Za-z0-9_-]{8,64}&v=\d{1,4}$/;

// Remember the tag this tab is on, for the single reload that follows a restore.
// sessionStorage: this tab only, gone when it closes. Returns false if it could not.
export function stashTagVisit(tag) {
	try {
		if (!tag || !tag.tagId || !tag.tagKey) return false;
		const url = buildTagLink(tag.tagId, tag.tagKey, window.location.origin, tag.version || 1, { bottles: false });
		const hash = url.slice(url.indexOf('#'));
		if (!RESUME_HASH.test(hash)) return false;
		sessionStorage.setItem(RESUME_KEY, JSON.stringify({ h: hash, at: Date.now() }));
		return true;
	} catch (e) {
		return false;
	}
}

// One use, then it is gone: returns the remembered "#t=…" fragment, or ''.
export function takeStashedTagHash() {
	let raw = null;
	try { raw = sessionStorage.getItem(RESUME_KEY); sessionStorage.removeItem(RESUME_KEY); } catch (e) { return ''; }
	if (!raw) return '';
	try {
		const v = JSON.parse(raw);
		if (!v || typeof v.h !== 'string' || !RESUME_HASH.test(v.h)) return '';
		if (!(Date.now() - Number(v.at) <= RESUME_TTL_MS)) return '';
		return v.h;
	} catch (e) {
		return '';
	}
}

// At start-up, with no fragment of its own: put the remembered tag link back so the
// normal tag entry runs exactly as on a fresh tap. Returns true if it did.
export function resumeStashedTagVisit() {
	if (typeof window === 'undefined' || (window.location.hash && window.location.hash.length > 1)) return false;
	const h = takeStashedTagHash();
	if (!h) return false;
	try {
		window.history.replaceState(null, '', window.location.pathname + window.location.search + h);
		return true;
	} catch (e) {
		return false;
	}
}

// Whether the visitor-page line is due for this room: a tag room, the server has
// answered, and the server says this connection is not the owner.
export function ownerEntryWanted(rd) {
	return !!(rd && rd.tag && rd.tag.tagKey && rd.ownerChecked === true && rd.isOwner !== true);
}

// Create, keep or remove the line for the room on screen. Safe to call often.
export function syncOwnerEntry(rd) {
	if (typeof document === 'undefined') return;
	const header = document.getElementById('main-header');
	let bar = document.getElementById('owner-entry-bar');
	if (!header || !header.parentNode || !ownerEntryWanted(rd)) { if (bar) bar.remove(); return; }
	ensureStyles();
	if (!bar) {
		bar = document.createElement('div');
		bar.id = 'owner-entry-bar';
		bar.className = 'owner-entry-bar';
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.id = 'owner-entry';
		btn.className = 'restore-entry';
		bar.appendChild(btn);
		header.parentNode.insertBefore(bar, header.nextSibling);
	}
	const btn = bar.firstChild;
	btn.textContent = t('restore.visitor_entry', "I'm the owner — restore access");
	btn.onclick = () => openRestoreDialog({ beforeReload: () => stashTagVisit(rd.tag) });
}

// Called after an owner link was opened on a device without the seed.
export function promptSeedIfMissing() {
	if (hasMasterSeed()) return;
	openRestoreDialog({ reason: t('restore.owner_link_banner', 'Owner access was added to this device. Restore your Owner backup next, so tag links are rebuilt exactly as printed on your stickers.') });
}
