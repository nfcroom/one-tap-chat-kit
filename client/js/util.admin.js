// The buyer's admin panel.
//
// This is the thing that makes the product sellable to a stranger: after
// deploying, the buyer renames the product, creates tags, sets how long a room
// lasts, and has a kill switch — all without redeploying or rewriting a tag.
//
// It is reachable only with the owner secret, which the server verifies on
// every request. There is no separate account system to set up, which is the
// point: zero added friction for the buyer.

import { t, getCurrentLanguage } from './util.i18n.js';
import { escapeHTML } from './util.string.js';
import { showAlert, showConfirm } from './util.dialog.js';
import {
	newTagId, buildTagLink, isValidTagId, isValidTagKey, deriveTagKey, deriveTagProof,
	getLinkBottles, setLinkBottles
} from './util.tags.js';
import {
	nfcLinkBudget, renderQr, webNfcSupported, writeTagWithWebNfc, injectStyles
} from './util.nfc.js';
import { getMasterSeed, hasMasterSeed } from './util.seed.js';
import { applyOwnerBackup, openRestoreDialog, buildOwnerLink } from './util.restore.js';
import { ensureOwnerFlowGroup } from './util.flow.js';
import { getOwnerSecret, saveOwnerSecret, isValidOwnerSecret } from './util.roomkeys.js';
import { createOwnerBackup } from './util.backup.js';
import { brand, applyBrandToDocument, onBrandChange } from './util.brand.js';

let panelRoot = null;
let ownerSecret = null;

// What the first-run guide needs to know. Kept in sync by the blocks below,
// which announce every change with the 'nfc-admin-changed' event.
const guideState = { tagCount: 0, notify: false };
const GUIDE_DISMISSED_LS = 'nfc_guide_dismissed';
const GUIDE_BRAND_LS = 'nfc_guide_brand';

function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function lsSet(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } }
function lsDel(key) { try { localStorage.removeItem(key); } catch (e) { /* private mode */ } }
function listen(name, fn) {
	if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener(name, fn);
}
function unlisten(name, fn) {
	if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener(name, fn);
}
function announceChange() {
	try { window.dispatchEvent(new Event('nfc-admin-changed')); } catch (e) { /* non-browser */ }
}

async function copyText(text) {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch (e) {
		try {
			const ta = document.createElement('textarea');
			ta.value = text;
			document.body.appendChild(ta);
			ta.select();
			const ok = document.execCommand('copy');
			ta.remove();
			return !!ok;
		} catch (err) { return false; }
	}
}

// ---- HTTP helpers -----------------------------------------------------------

async function api(path, method, body) {
	const res = await fetch(path, {
		method: method || 'GET',
		headers: {
			'Content-Type': 'application/json',
			'x-owner-secret': ownerSecret || ''
		},
		body: body ? JSON.stringify(body) : undefined
	});
	let data = null;
	try { data = await res.json(); } catch (e) { data = null; }
	if (!res.ok || !data || data.ok !== true) {
		const err = new Error((data && data.error) || ('http_' + res.status));
		err.code = (data && data.error) || ('http_' + res.status);
		throw err;
	}
	return data;
}

// ---- Rendering --------------------------------------------------------------

export function adminSectionHtml() {
	return `
		<div id="admin-panel">
			<div id="admin-body">
				<div class="settings-section"><div class="settings-item-desc">${t('admin.loading', 'Loading…')}</div></div>
			</div>
		</div>
	`;
}

export async function bindAdminPanel(root, secret) {
	panelRoot = root;
	ownerSecret = secret;
	const body = root ? root.querySelector('#admin-body') : null;
	if (!body) return;
	if (!ownerSecret) {
		body.innerHTML = `<div class="settings-item-desc">${escapeHTML(t('admin.need_owner', 'Open your owner link to administer this node.'))}</div>`;
		return;
	}

	let state;
	try {
		state = await api('/api/admin/state');
	} catch (e) {
		body.innerHTML = `<div class="settings-item-desc">${escapeHTML(
			e.code === 'forbidden'
				? t('admin.forbidden', 'This device is not the owner of this node.')
				: t('admin.load_failed', 'Could not load the admin panel.')
		)}</div>`;
		return;
	}

	render(body, state);
}

function render(body, state) {
	body.innerHTML = '';
	guideState.tagCount = (state.tags || []).length;
	guideState.notify = !!state.notifyUrl;

	// Order = what a new owner does: (guide, first run only) → stickers →
	// alerts → account/backup. Everything rarely needed is folded away.
	body.appendChild(quickStartBlock());
	body.appendChild(tagsBlock(state.tags));
	body.appendChild(notifyBlock(state.notifyUrl || '', state.notifyLang || getCurrentLanguage()));
	body.appendChild(accountBlock());

	const advanced = el('details', 'settings-section admin-advanced');
	const summary = el('summary', 'admin-advanced-summary');
	const titleNode = el('strong', 'admin-advanced-summary-title');
	titleNode.textContent = t('admin.advanced', 'More options');
	const hintNode = el('span', 'admin-advanced-summary-hint');
	hintNode.textContent = t('admin.advanced_hint', 'Brand, security and abuse reports — open only if you need them');
	summary.appendChild(titleNode);
	summary.appendChild(hintNode);
	advanced.appendChild(summary);
	advanced.id = 'admin-more';
	advanced.appendChild(brandBlock(state.brand));
	advanced.appendChild(securityBlock(state));
	advanced.appendChild(reportsBlock(state.reports));
	const reopen = button(t('admin.guide_reopen', 'Show the getting-started guide again'));
	reopen.id = 'admin-guide-reopen';
	reopen.onclick = () => { lsDel(GUIDE_DISMISSED_LS); announceChange(); reopen.textContent = t('admin.saved', 'Saved'); };
	advanced.appendChild(reopen);
	body.appendChild(advanced);
}

// ---- First-run guide --------------------------------------------------------
// Shown only until the three essentials are done (or the owner hides it). It
// used to sit at the top of Node Admin forever.

function quickStartBlock() {
	const wrap = el('div', 'settings-section admin-quickstart');
	wrap.id = 'admin-guide';
	let drawn = false;
	const draw = () => {
		if (drawn && wrap.isConnected === false) {
			unlisten('nfc-admin-changed', draw);
			return;
		}
		drawn = true;
		wrap.textContent = '';
		const items = [
			{ done: guideState.tagCount > 0, text: t('admin.guide_step_tag', 'Create your first sticker and write its link to an NFC tag'), target: 'admin-stickers' },
			{ done: lsGet('nfc_backup_done') === '1', text: t('admin.guide_step_backup', 'Download the owner backup — the only way back after a new phone or cleared browser'), target: 'admin-account' },
			{ done: guideState.notify, text: t('admin.guide_step_notify', 'Set up message alerts so visitors’ notes are pushed to your phone'), target: 'admin-notify-block' },
			{ done: lsGet(GUIDE_BRAND_LS) === '1', optional: true, text: t('admin.guide_step_brand', 'Optional: set your brand name and contact details (under More options)'), target: 'admin-more' }
		];
		const finished = items.filter((i) => !i.optional).every((i) => i.done);
		wrap.hidden = finished || lsGet(GUIDE_DISMISSED_LS) === '1';
		if (wrap.hidden) return;
		wrap.appendChild(sectionTitle(t('admin.guide_title', 'Getting started')));
		const lead = el('div', 'settings-item-desc admin-quickstart-lead');
		lead.textContent = t('admin.guide_lead', 'Do these three things and your node is ready. This card disappears when they are done.');
		wrap.appendChild(lead);
		const list = el('ul', 'admin-quickstart-list');
		list.style.cssText = 'list-style:none;margin:8px 0;padding:0;';
		for (const item of items) {
			const li = el('li', 'admin-quickstart-step' + (item.done ? ' is-done' : ''));
			li.style.cssText = 'display:flex;gap:8px;align-items:flex-start;padding:4px 0;';
			const mark = el('span', 'admin-quickstart-mark');
			mark.textContent = item.done ? '✓' : '○';
			mark.style.cssText = 'flex:none;width:1.2em;text-align:center;' + (item.done ? 'color:#34c759;font-weight:700;' : 'opacity:.55;');
			const link = el('button', 'admin-quickstart-link');
			link.type = 'button';
			link.textContent = item.text;
			link.style.cssText = 'all:unset;cursor:pointer;line-height:1.4;' + (item.done ? 'opacity:.55;text-decoration:line-through;' : '');
			link.onclick = () => {
				const node = document.getElementById(item.target);
				if (!node) return;
				if (node.tagName === 'DETAILS') node.open = true;
				node.scrollIntoView({ behavior: 'smooth', block: 'start' });
			};
			li.appendChild(mark);
			li.appendChild(link);
			list.appendChild(li);
		}
		wrap.appendChild(list);
		const hide = button(t('admin.guide_dismiss', 'Hide this guide'));
		hide.onclick = () => { lsSet(GUIDE_DISMISSED_LS, '1'); announceChange(); };
		wrap.appendChild(hide);
	};
	listen('nfc-admin-changed', draw);
	draw();
	return wrap;
}

// ---- Brand ------------------------------------------------------------------

function brandBlock(currentBrand) {
	const wrap = el('div', 'settings-section');
	wrap.appendChild(sectionTitle(t('admin.brand', 'Your brand')));

	const note = el('div', 'settings-item-desc');
	note.textContent = t('admin.brand_note',
		'These values replace every mention of a vendor name on this node. Changes apply immediately — no redeploy, no rewriting tags.');
	wrap.appendChild(note);

	const fields = [
		['name', t('admin.brand_name', 'Product name'), 'e.g. Acme Chat'],
		['tagline', t('admin.brand_tagline', 'Tagline'), 'e.g. Tap to talk to our team'],
		['footer', t('admin.brand_footer', 'Footer text (leave empty for none)'), ''],
		['contactEmail', t('admin.brand_email', 'Contact email for abuse reports'), 'you@example.com'],
		['privacyUrl', t('admin.brand_privacy', 'Privacy policy URL'), 'https://…'],
		['termsUrl', t('admin.brand_terms', 'Terms URL'), 'https://…']
	];

	const inputs = {};
	for (const [key, label, placeholder] of fields) {
		// A two-column grid instead of .settings-item's horizontal flex keeps
		// Chinese labels on one line even when the input is 100% wide.
		const row = el('div', 'admin-form-row');
		const input = document.createElement('input');
		input.type = 'text';
		input.id = 'admin-brand-' + key;
		input.value = currentBrand[key] || '';
		input.placeholder = placeholder;
		input.maxLength = 400;

		const lab = el('label', 'admin-form-label');
		lab.htmlFor = input.id;
		lab.textContent = label;
		row.appendChild(lab);
		row.appendChild(input);
		inputs[key] = input;
		wrap.appendChild(row);
	}

	const save = button(t('admin.brand_save', 'Save brand'), 'ui-btn-primary');
	save.onclick = async () => {
		save.disabled = true;
		const payload = {};
		for (const key of Object.keys(inputs)) payload[key] = inputs[key].value;
		try {
			const res = await api('/api/admin/brand', 'POST', { brand: payload });
			// Reflect it immediately, without a reload.
			Object.assign(brand(), res.brand);
			applyBrandToDocument();
			window.dispatchEvent(new CustomEvent('brandChange', { detail: res.brand }));
			save.textContent = t('admin.saved', 'Saved');
			lsSet(GUIDE_BRAND_LS, '1');
			announceChange();
		} catch (e) {
			await showAlert(t('admin.brand_failed', 'Could not save the brand settings.'));
		} finally {
			save.disabled = false;
			setTimeout(() => { save.textContent = t('admin.brand_save', 'Save brand'); }, 1500);
		}
	};
	wrap.appendChild(save);

	return wrap;
}

// ---- Tags -------------------------------------------------------------------

function tagsBlock(tags) {
	const wrap = el('div', 'settings-section');
	wrap.id = 'admin-stickers';
	wrap.appendChild(sectionTitle(t('admin.stickers_title', 'Stickers')));

	const note = el('div', 'settings-item-desc');
	note.textContent = t('admin.stickers_intro',
		'Each time you press “Create a tag” you get one new sticker with its own link. Write that link to one NFC tag. The name is only a label for you (shown in this list and in alerts) — it never changes the link.');
	wrap.appendChild(note);
	// Only an owner who already has stickers needs this warning: the very first
	// tag creates the master seed, so a brand-new node must not start with a red alarm.
	let seedWarn = null;
	if (tags.length && !hasMasterSeed()) {
		seedWarn = el('div', 'settings-item-desc ui-warn');
		seedWarn.textContent = t('admin.seed_missing',
			'This device does not have your master seed. Restore your Owner backup first, otherwise new links will not match the stickers you already printed.');
		wrap.appendChild(seedWarn);
	}

	const legacyCount = tags.filter((x) => !x.proofSet).length;
	if (legacyCount) {
		const legacy = el('div', 'settings-item-desc');
		legacy.id = 'tags-legacy-note';
		legacy.textContent = t('admin.legacy_tags', '{n} older tag(s) have no key check yet. Reset the link and rewrite the sticker to add it.').replace('{n}', legacyCount);
		wrap.appendChild(legacy);
	}

	const list = el('div', 'admin-tag-list');
	if (!tags.length) {
		const empty = el('div', 'settings-item-desc admin-no-tags');
		empty.textContent = t('admin.no_tags', 'No tags yet. Create one below.');
		list.appendChild(empty);
	}
	tags.forEach((tag, index) => list.appendChild(tagRow(tag, undefined, false, index + 1)));
	wrap.appendChild(list);

	const nameWrap = el('div', 'admin-tag-name-picker');
	const nameLab = el('label', 'admin-form-label');
	nameLab.htmlFor = 'admin-new-tag-name';
	nameLab.textContent = t('admin.tag_name_label', 'Tag name (auto-numbered if blank, shown in alerts)');
	const nameInput = document.createElement('input');
	nameInput.type = 'text';
	nameInput.id = 'admin-new-tag-name';
	nameInput.className = 'ui-field ui-field-sm';
	nameInput.maxLength = 40;
	nameInput.placeholder = t('admin.default_label_named', 'Sticker {n}').replace('{n}', String(tags.length + 1));
	nameWrap.appendChild(nameLab);
	nameWrap.appendChild(nameInput);
	const chips = el('div', 'admin-tag-chips');
	const chipKeys = [
		'admin.tag_chip_desk', 'admin.tag_chip_room', 'admin.tag_chip_table',
		'admin.tag_chip_luggage', 'admin.tag_chip_keys', 'admin.tag_chip_parking',
		'admin.tag_chip_pet', 'admin.tag_chip_door'
	];
	for (const chipKey of chipKeys) {
		const chip = button(t(chipKey, ''), 'admin-tag-chip');
		chip.type = 'button';
		chip.onclick = () => { nameInput.value = chip.textContent; };
		chips.appendChild(chip);
	}
	nameWrap.appendChild(chips);
	wrap.appendChild(nameWrap);

	const create = button(t('admin.tag_create', 'Create a tag'), 'ui-btn-primary');
	create.onclick = async () => {
		if (tags.length && !(await requireSeed())) return;
		let backupDone = false;
		try { backupDone = localStorage.getItem('nfc_backup_done') === '1'; } catch (e) {}
		if (!tags.length && !backupDone) {
			const proceed = await showConfirm(
				t('admin.backup_before_tag', 'You have not downloaded your owner backup yet. If you lose this browser you cannot manage these tags. Create a tag anyway? (You can download the backup further down this page.)'),
				{ danger: true }
			);
			if (!proceed) return;
		}
		create.disabled = true;
		try {
			const tagId = newTagId();
			const version = 1;
			const seed = getMasterSeed();
			await ensureOwnerFlowGroup(seed);
			const tagKey = await deriveTagKey(seed, tagId, version);
			const res = await api('/api/admin/tag', 'POST', {
				id: tagId,
				label: String(nameInput.value || '').trim().slice(0, 40) ||
					t('admin.default_label_named', 'Sticker {n}').replace('{n}', String(tags.length + 1)),
				mode: 'daily',
				validDays: 1,
				tzOffsetMinutes: -new Date().getTimezoneOffset(),
				rotateHour: 0,
				version,
				// Registers key possession: the node stores only a hash of this.
				proof: await deriveTagProof(tagKey, tagId, version)
			});
			const url = buildTagLink(tagId, tagKey, undefined, version);
			const empty = list.querySelector('.admin-no-tags');
			if (empty) empty.remove();
			list.appendChild(tagRow(res.tag, url, true, tags.length + 1));
			tags.push(res.tag);
			if (seedWarn) { seedWarn.remove(); seedWarn = null; }
			guideState.tagCount = tags.length;
			announceChange();
			nameInput.value = '';
			nameInput.placeholder = t('admin.default_label_named', 'Sticker {n}').replace('{n}', String(tags.length + 1));
			const budget = nfcLinkBudget(url);
			let msg = t('admin.tag_created', 'Tag created. Write this link to your NFC tag:') + '\n\n' + url;
			if (!budget.fitsNtag213) {
				msg += '\n\n' + t('admin.tag_created_long', 'Note: this link is {n} bytes, more than an NTAG213 holds (144). Use NTAG215 or the QR code.').replace('{n}', budget.tagBytes);
			}
			await copyText(url);
			await showAlert(msg);
		} catch (e) {
			await showAlert(t('admin.tag_create_failed', 'Could not create the tag.'));
		} finally {
			create.disabled = false;
		}
	};
	wrap.appendChild(create);

	// Drift bottles need the group key inside every link; that makes the link
	// ~47 bytes longer, so it stays off unless the owner asks for it.
	const bottleRow = el('label', 'admin-bottles-toggle settings-item-desc');
	bottleRow.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin-top:12px;cursor:pointer;';
	const bottleBox = document.createElement('input');
	bottleBox.type = 'checkbox';
	bottleBox.id = 'admin-link-bottles';
	bottleBox.checked = getLinkBottles();
	bottleBox.onchange = () => {
		setLinkBottles(bottleBox.checked);
		try { window.dispatchEvent(new Event('nfc-links-changed')); } catch (e) { /* ignore */ }
	};
	const bottleText = el('span', '');
	bottleText.textContent = t('admin.bottles_toggle', 'Add the drift-bottle key to new links (about 47 bytes longer)');
	bottleRow.appendChild(bottleBox);
	bottleRow.appendChild(bottleText);
	wrap.appendChild(bottleRow);
	const bottleNote = el('div', 'settings-item-desc');
	bottleNote.textContent = t('admin.bottles_note', 'Off by default so links fit NTAG213 stickers. Turn it on only if you want drift bottles between your stickers; then use NTAG215 or QR codes.');
	wrap.appendChild(bottleNote);

	return wrap;
}

// Without the master seed, getMasterSeed() would silently invent a NEW one and
// every link derived from it would differ from the stickers already printed.
// A device that administers existing tags but has no seed must restore first.
async function requireSeed() {
	if (hasMasterSeed()) return true;
	await showAlert(t('admin.seed_missing', 'This device does not have your master seed. Restore your Owner backup first, otherwise new links will not match the stickers you already printed.'));
	openRestoreDialog();
	return false;
}

function tagRow(tag, url, isNew, fallbackIndex) {
	const row = el('div', 'settings-item');
	row.style.cssText = 'display:block;padding:10px 0;border-top:1px solid #e5e5ea;';

	const head = el('div', '');
	head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;';

	const title = el('div', '');
	title.style.fontWeight = '600';
	title.textContent = tag.label || tag.id;
	head.appendChild(title);

	const badge = el('span', 'ui-badge ' + (tag.enabled ? 'is-on' : 'is-off'));
	badge.textContent = tag.enabled ? t('admin.tag_on', 'active') : t('admin.tag_off', 'off');
	head.appendChild(badge);
	row.appendChild(head);

	const detail = el('div', 'settings-item-desc');
	detail.style.marginTop = '4px';
	detail.textContent = describeTag(tag);
	row.appendChild(detail);

	// The link, its size on a tag, and the three things an owner does with it.
	const link = el('div', 'nfc-preview');
	link.textContent = url || t('admin.link_rebuilding', 'Rebuilding link…');
	row.appendChild(link);
	const bytesLine = el('div', 'settings-item-desc admin-link-bytes');
	row.appendChild(bytesLine);

	const tools = el('div', 'nfc-row admin-link-tools');
	const copyBtn = button(t('admin.link_copy', 'Copy link'), 'ui-btn-primary');
	const qrBtn = button(t('nfc.show_qr', 'Show QR code'));
	const writeBtn = button(t('nfc.write_tag', 'Write to tag'));
	writeBtn.hidden = !webNfcSupported();
	copyBtn.disabled = qrBtn.disabled = writeBtn.disabled = true;
	tools.appendChild(copyBtn);
	tools.appendChild(qrBtn);
	tools.appendChild(writeBtn);
	row.appendChild(tools);
	const qrBox = el('div', 'nfc-qr');
	qrBox.hidden = true;
	row.appendChild(qrBox);

	let currentUrl = '';
	let currentKey = '';
	const resetQr = () => { qrBox.hidden = true; qrBtn.textContent = t('nfc.show_qr', 'Show QR code'); };
	const setLink = (nextUrl) => {
		currentUrl = nextUrl;
		link.textContent = nextUrl;
		const budget = nfcLinkBudget(nextUrl);
		const key = budget.fitsNtag213 ? 'admin.link_bytes_ok' : budget.fitsNtag215 ? 'admin.link_bytes_215' : 'admin.link_bytes_long';
		const fallback = budget.fitsNtag213 ? '{n} bytes · fits NTAG213'
			: budget.fitsNtag215 ? '{n} bytes · too long for NTAG213 (144) — use NTAG215 or the QR code'
				: '{n} bytes · too long for any NFC tag — use the QR code';
		bytesLine.textContent = t(key, fallback).replace('{n}', budget.tagBytes);
		bytesLine.classList.toggle('ui-warn', !budget.fitsNtag213);
		copyBtn.disabled = qrBtn.disabled = writeBtn.disabled = false;
		resetQr();
	};
	const withKey = (key) => {
		currentKey = key;
		setLink(buildTagLink(tag.id, key, undefined, tag.version || 1));
	};
	if (url) {
		// A freshly created tag already has its link; keep the key so the
		// bottle switch can rebuild it.
		currentKey = new URL(url).hash.match(/[#&]k=([^&]+)/)
			? decodeURIComponent(new URL(url).hash.match(/[#&]k=([^&]+)/)[1]) : '';
		setLink(url);
	} else if (!hasMasterSeed()) {
		link.textContent = t('admin.link_failed', 'Import your owner backup to rebuild this link.');
	} else {
		ensureOwnerFlowGroup(getMasterSeed()).then(() => deriveTagKey(getMasterSeed(), tag.id, tag.version || 1))
			.then(withKey)
			.catch(() => { link.textContent = t('admin.link_failed', 'Import your owner backup to rebuild this link.'); });
	}
	listen('nfc-links-changed', () => {
		if (row.isConnected && currentKey) withKey(currentKey);
	});

	copyBtn.onclick = async () => {
		const ok = await copyText(currentUrl);
		copyBtn.textContent = ok ? t('nfc.copied', 'Copied') : t('action.copy_manually', 'Copy this link manually');
		setTimeout(() => { copyBtn.textContent = t('admin.link_copy', 'Copy link'); }, 1500);
	};
	qrBtn.onclick = async () => {
		if (!qrBox.hidden) { resetQr(); return; }
		const ok = await renderQr(qrBox, currentUrl);
		if (ok) {
			qrBox.hidden = false;
			qrBtn.textContent = t('nfc.hide_qr', 'Hide QR code');
		} else {
			qrBtn.textContent = t('nfc.qr_unavailable', 'QR code unavailable');
		}
	};
	writeBtn.onclick = async () => {
		writeBtn.disabled = true;
		const res = await writeTagWithWebNfc(currentUrl);
		writeBtn.disabled = false;
		let msg;
		if (res.ok) msg = t('nfc.written', 'Written — tap it to test');
		else if (res.reason === 'NotAllowedError' || res.reason === 'SecurityError') msg = t('nfc.write_locked', 'Tag locked or permission denied — use a blank tag or NFC Tools');
		else if (res.reason === 'NetworkError') msg = t('nfc.write_retry', 'Lost contact — hold the tag steady and try again');
		else msg = t('nfc.write_failed', 'Write failed — copy the link instead');
		writeBtn.textContent = msg;
		setTimeout(() => { writeBtn.textContent = t('nfc.write_tag', 'Write to tag'); }, 5000);
	};

	const fieldsGrid = el('div', 'admin-tag-fields');
	const addField = (labelText, inputEl, fullWidth) => {
		const box = el('div', 'admin-tag-field' + (fullWidth ? ' admin-tag-field-full' : ''));
		const lab = document.createElement('label');
		lab.textContent = labelText;
		if (inputEl.id) lab.htmlFor = inputEl.id;
		box.appendChild(lab);
		box.appendChild(inputEl);
		fieldsGrid.appendChild(box);
	};

	const labelInput = document.createElement('input');
	labelInput.id = 'tag-label-' + tag.id;
	labelInput.type = 'text';
	labelInput.maxLength = 40;
	const autoName = t('admin.default_label_named', 'Sticker {n}').replace('{n}', String(fallbackIndex || 1));
	const legacyPlaceholder = ['my tag', '我的标签', 'mi etiqueta', 'mon étiquette', 'mein tag'];
	labelInput.value = legacyPlaceholder.includes(String(tag.label || '').trim().toLowerCase()) ? '' : (tag.label || '');
	labelInput.placeholder = autoName;
	labelInput.className = 'ui-field ui-field-sm';
	addField(t('admin.tag_name_label', 'Tag name (auto-numbered if blank, shown in alerts)'), labelInput, true);

	const modeSelect = document.createElement('select');
	modeSelect.id = 'tag-mode-' + tag.id;
	modeSelect.className = 'language-select';
	for (const [value, label] of [
		['daily', t('admin.mode_daily', 'New room every day')],
		['weekly', t('admin.mode_weekly', 'New room every week')],
		['fixed', t('admin.mode_fixed', 'One room, never rotates')]
	]) {
		const opt = document.createElement('option');
		opt.value = value;
		opt.textContent = label;
		if (tag.mode === value) opt.selected = true;
		modeSelect.appendChild(opt);
	}
	addField(t('admin.tag_mode_label', 'Room rotation'), modeSelect, true);

	// Who visitors can see. Tags made before this setting existed are shared, so
	// nothing changes for stickers already in use until the owner picks doorbell.
	const policySelect = document.createElement('select');
	policySelect.id = 'tag-policy-' + tag.id;
	policySelect.className = 'language-select';
	for (const [value, label] of [
		['doorbell', t('admin.policy_doorbell', 'Only you (doorbell, recommended)')],
		['shared', t('admin.policy_shared', 'Everyone in the room (shared)')]
	]) {
		const opt = document.createElement('option');
		opt.value = value;
		opt.textContent = label;
		if ((tag.policy === 'doorbell' ? 'doorbell' : 'shared') === value) opt.selected = true;
		policySelect.appendChild(opt);
	}
	addField(t('admin.tag_policy_label', 'Who visitors can see'), policySelect, true);

	const daysInput = document.createElement('input');
	daysInput.id = 'tag-days-' + tag.id;
	daysInput.type = 'number';
	daysInput.min = '0';
	daysInput.max = '3650';
	daysInput.value = String(tag.validDays === undefined ? 1 : tag.validDays);
	daysInput.title = t('admin.valid_days', 'How many days a room stays open (0 = forever)');
	daysInput.className = 'ui-field ui-field-sm';
	addField(t('admin.tag_days_label', 'Valid days (0 = forever)'), daysInput, true);

	const fromInput = document.createElement('input');
	fromInput.id = 'tag-from-' + tag.id;
	fromInput.type = 'time';
	fromInput.value = minutesToTime(tag.openFrom);
	fromInput.title = t('admin.hours_from', 'Opening time (blank = always open)') + ' ' + t('admin.hours_tz_note', 'Times follow the time zone of the device that saved them (a fixed offset; clock changes are not followed).');
	fromInput.className = 'ui-field ui-field-sm';
	addField(t('admin.tag_open_from_label', 'Open from (blank = 24/7)'), fromInput, false);

	const toInput = document.createElement('input');
	toInput.id = 'tag-to-' + tag.id;
	toInput.type = 'time';
	toInput.value = minutesToTime(tag.openTo);
	toInput.title = t('admin.hours_to', 'Closing time (blank = always open)') + ' ' + t('admin.hours_tz_note', 'Times follow the time zone of the device that saved them (a fixed offset; clock changes are not followed).');
	toInput.className = 'ui-field ui-field-sm';
	addField(t('admin.tag_open_to_label', 'Open until (blank = 24/7)'), toInput, false);

	// Name, rotation, hours, reset and delete are rarely needed: fold them away.
	const more = el('details', 'admin-tag-more');
	const moreSummary = el('summary', 'admin-tag-more-summary');
	moreSummary.textContent = t('admin.tag_more', 'More settings (name, rotation, hours, reset, delete)');
	moreSummary.style.cssText = 'cursor:pointer;margin-top:10px;font-size:13px;opacity:.8;';
	more.appendChild(moreSummary);
	more.appendChild(fieldsGrid);
	const controls = el('div', 'nfc-row');

	const save = button(t('admin.save', 'Save'), 'ui-btn-primary');
	save.onclick = async () => {
		save.disabled = true;
		try {
			const res = await api('/api/admin/tag/' + encodeURIComponent(tag.id), 'PUT', {
				label: String(labelInput.value || '').trim().slice(0, 40) || autoName,
				mode: modeSelect.value,
				policy: policySelect.value,
				validDays: Number(daysInput.value),
				tzOffsetMinutes: -new Date().getTimezoneOffset(),
				openFrom: toMinutes(fromInput.value),
				openTo: toMinutes(toInput.value)
			});
			title.textContent = res.tag.label || res.tag.id;
			detail.textContent = describeTag(res.tag);
			save.textContent = t('admin.saved', 'Saved');
		} catch (e) {
			await showAlert(t('admin.tag_save_failed', 'Could not save the tag.'));
		} finally {
			save.disabled = false;
			setTimeout(() => { save.textContent = t('admin.save', 'Save'); }, 1500);
		}
	};
	controls.appendChild(save);

	const toggle = button(tag.enabled ? t('admin.tag_disable', 'Turn off') : t('admin.tag_enable', 'Turn on'));
	toggle.onclick = async () => {
		toggle.disabled = true;
		try {
			const res = await api('/api/admin/tag/' + encodeURIComponent(tag.id), 'PUT', { enabled: !tag.enabled });
			badge.textContent = res.tag.enabled ? t('admin.tag_on', 'active') : t('admin.tag_off', 'off');
			badge.className = 'ui-badge ' + (res.tag.enabled ? 'is-on' : 'is-off');
			toggle.textContent = res.tag.enabled ? t('admin.tag_disable', 'Turn off') : t('admin.tag_enable', 'Turn on');
			tag.enabled = res.tag.enabled;
		} catch (e) {
			await showAlert(t('admin.tag_save_failed', 'Could not save the tag.'));
		} finally {
			toggle.disabled = false;
		}
	};
	controls.appendChild(toggle);

	// Two ways to reset. "Reset link": the old link stops working, notes already left
	// under it stay readable by the owner until they expire. "Reset and delete old
	// notes": the same, and the notes left under the old link are deleted too.
	const doReset = async (purge) => {
		if (!(await requireSeed())) return;
		const ok = await showConfirm(
			purge
				? t('admin.tag_reset_purge_confirm', 'Reset this link and delete every note left under the old link? This cannot be undone. The sticker already written must be replaced.')
				: t('admin.tag_reset_confirm', 'Reset this link? The sticker already written must be replaced. Notes already left under the old link stay readable by you until they expire.'),
			{ danger: true }
		);
		if (!ok) return;
		reset.disabled = true;
		resetPurge.disabled = true;
		try {
			const nextVersion = (Number(tag.version) || 1) + 1;
			const nextKey = await deriveTagKey(getMasterSeed(), tag.id, nextVersion);
			const body = { proof: await deriveTagProof(nextKey, tag.id, nextVersion) };
			if (purge) body.purge = true;
			const res = await api('/api/admin/tag/' + encodeURIComponent(tag.id) + '/reset', 'POST', body);
			tag.version = res.tag.version;
			await ensureOwnerFlowGroup(getMasterSeed());
			withKey(await deriveTagKey(getMasterSeed(), tag.id, tag.version));
			detail.textContent = describeTag(tag);
			if (!purge) await showAlert(t('admin.tag_reset_done', 'Link reset. Rewrite this sticker before using it again.'));
			else if (res.purged) await showAlert(t('admin.tag_reset_done_purged', 'Link reset and old notes deleted. Rewrite this sticker before using it again.'));
			else await showAlert(t('admin.tag_reset_purge_partial', 'Link reset, but the old notes could not all be deleted. They stay until they expire. Rewrite this sticker before using it again.'));
		} catch (e) {
			await showAlert(e && e.code === 'version_limit'
				? t('admin.tag_reset_limit', 'This tag has been reset the maximum number of times and cannot get a new link. Create a new tag instead.')
				: t('admin.tag_reset_failed', 'Could not reset this link.'));
		} finally {
			reset.disabled = false;
			resetPurge.disabled = false;
		}
	};
	const reset = button(t('admin.tag_reset', 'Reset link'), 'ui-btn-danger');
	reset.onclick = () => doReset(false);
	controls.appendChild(reset);
	const resetPurge = button(t('admin.tag_reset_purge', 'Reset and delete old notes'), 'ui-btn-danger');
	resetPurge.onclick = () => doReset(true);
	controls.appendChild(resetPurge);

	const remove = button(t('admin.tag_delete', 'Delete'), 'ui-btn-danger');
	remove.classList.add('ui-btn-danger');
	remove.onclick = async () => {
		const ok = await showConfirm(
			t('admin.tag_delete_confirm', 'Delete this tag? Links already written to it will stop working.'),
			{ danger: true }
		);
		if (!ok) return;
		try {
			await api('/api/admin/tag/' + encodeURIComponent(tag.id), 'DELETE');
			row.remove();
			guideState.tagCount = Math.max(0, guideState.tagCount - 1);
			announceChange();
		} catch (e) {
			await showAlert(t('admin.tag_delete_failed', 'Could not delete the tag.'));
		}
	};
	controls.appendChild(remove);

	more.appendChild(controls);
	row.appendChild(more);
	return row;
}

function describeTag(tag) {
	const parts = [];
	if (tag.mode === 'fixed') {
		parts.push(t('admin.desc_fixed', 'one permanent room'));
	} else if (tag.mode === 'weekly') {
		parts.push(t('admin.desc_weekly', 'a new room each week'));
	} else {
		parts.push(t('admin.desc_daily', 'a new room each day'));
	}
	parts.push(tag.policy === 'doorbell'
		? t('admin.desc_doorbell', 'visitors reach only you')
		: t('admin.desc_shared', 'visitors see each other'));
	const days = Number(tag.validDays || 0);
	parts.push(days > 0
		? t('admin.desc_valid', 'each room stays open {n} day(s)').replace('{n}', days)
		: t('admin.desc_forever', 'rooms never expire'));
	if (tag.openFrom !== null && tag.openTo !== null && tag.openFrom !== undefined && tag.openTo !== undefined) {
		parts.push(t('admin.desc_hours', 'open {a}–{b}')
			.replace('{a}', minutesToTime(tag.openFrom)).replace('{b}', minutesToTime(tag.openTo)));
	}
	if ((tag.version || 1) > 1) parts.push(t('admin.desc_version', 'link v{n}').replace('{n}', tag.version));
	parts.push(tag.proofSet ? t('admin.desc_key_check', 'key check on') : t('admin.desc_key_check_off', 'older tag (reset the link to add the key check)'));
	return parts.join(' · ');
}

// ---- Encrypted owner backup -------------------------------------------------

function accountBlock() {
	const wrap = el('div', 'settings-section');
	wrap.id = 'admin-account';
	wrap.appendChild(sectionTitle(t('admin.account_title', 'Account and backup')));

	const intro = el('div', 'settings-item-desc');
	intro.textContent = t('admin.account_intro', 'This node has one kind of administrator: the node owner. Any device that holds the owner key can manage it. There are two ways to carry that key:');
	wrap.appendChild(intro);

	const backupHead = el('div', 'admin-account-head');
	backupHead.style.cssText = 'font-weight:600;margin-top:12px;';
	backupHead.textContent = t('admin.account_backup_h', '① Owner backup file (recommended — the complete one)');
	wrap.appendChild(backupHead);
	const note = el('div', 'settings-item-desc');
	note.textContent = t('admin.account_backup_d', 'An encrypted file with the owner key plus the master seed. After a new phone or cleared browser it restores your admin rights and rebuilds every sticker link.');
	wrap.appendChild(note);

	const pass = document.createElement('input');
	pass.type = 'password';
	pass.placeholder = t('admin.backup_passphrase', 'Backup passphrase (8+ characters)');
	pass.className = 'ui-field';
	pass.style.cssText = 'width:100%;box-sizing:border-box;margin:10px 0';
	wrap.appendChild(pass);

	const actions = el('div', 'nfc-row');
	const download = button(t('admin.backup_download', 'Download encrypted backup'), 'ui-btn-primary');
	download.onclick = async () => {
		try {
			const blob = new Blob([await createOwnerBackup(pass.value, {
				masterSeed: getMasterSeed(),
				ownerSecret: getOwnerSecret()
			})], { type: 'application/json' });
			const a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = 'owner-backup.json';
			a.click();
			const href = a.href;
			setTimeout(() => { try { URL.revokeObjectURL(href); } catch (e) {} }, 10000);
			try { localStorage.setItem('nfc_backup_done', '1'); } catch (e) {}
			announceChange();
			await showAlert(t('admin.backup_saved', 'Backup downloaded. Store it away from this device.'));
		} catch (e) {
			await showAlert(t('admin.backup_failed', 'Could not create the backup. Use at least 8 characters.'));
		}
	};
	actions.appendChild(download);

	const file = document.createElement('input');
	file.type = 'file';
	file.accept = '.json,application/json';
	file.style.cssText = 'display:none';
	const restore = button(t('admin.backup_restore', 'Restore from backup'));
	restore.onclick = () => file.click();
	file.onchange = async () => {
		const chosen = file.files && file.files[0];
		if (!chosen) return;
		try {
			const r = await applyOwnerBackup(await chosen.text(), pass.value);
			await showAlert(r.owner
				? t('admin.backup_restored', 'Backup restored. Reloading the panel.')
				: t('restore.seed_only', 'Your tag links are restored, but this node no longer accepts that owner key (it was reset). Use a new CLAIM_TOKEN together with RESET_OWNER to take the node back.'));
			window.location.reload();
		} catch (e) {
			await showAlert(t('admin.backup_restore_failed', 'Could not restore that file. Check the passphrase.'));
		}
	};
	actions.appendChild(restore);
	actions.appendChild(file);
	wrap.appendChild(actions);

	// The owner link / credential: admin rights only, no master seed.
	const linkHead = el('div', 'admin-account-head');
	linkHead.style.cssText = 'font-weight:600;margin-top:16px;';
	linkHead.textContent = t('admin.account_link_h', '② Owner link / owner credential (admin rights only)');
	wrap.appendChild(linkHead);
	const linkNote = el('div', 'settings-item-desc nfc-warn');
	linkNote.textContent = t('admin.account_link_d', 'Contains the owner key only, not the master seed. Use it to make a second phone an administrator. Never send it to anyone or write it to a tag.');
	wrap.appendChild(linkNote);
	const linkActions = el('div', 'nfc-row');
	const ownerLinkBtn = button(t('nfc.owner_link_copy', 'Copy owner link'));
	ownerLinkBtn.id = 'admin-owner-link-copy';
	const ownerCredBtn = button(t('nfc.owner_copy', 'Copy owner credential'));
	ownerCredBtn.id = 'admin-owner-copy';
	const secret = getOwnerSecret() || ownerSecret || '';
	if (secret) {
		const flash = (btn, label) => { btn.textContent = t('nfc.copied', 'Copied'); setTimeout(() => { btn.textContent = label; }, 1600); };
		ownerLinkBtn.onclick = async () => { await copyText(buildOwnerLink(secret)); flash(ownerLinkBtn, t('nfc.owner_link_copy', 'Copy owner link')); };
		ownerCredBtn.onclick = async () => { await copyText(secret); flash(ownerCredBtn, t('nfc.owner_copy', 'Copy owner credential')); };
	} else {
		ownerLinkBtn.disabled = ownerCredBtn.disabled = true;
	}
	linkActions.appendChild(ownerLinkBtn);
	linkActions.appendChild(ownerCredBtn);
	wrap.appendChild(linkActions);

	const same = el('div', 'settings-item-desc');
	same.style.marginTop = '10px';
	same.textContent = t('admin.account_same', 'Both give exactly the same permissions. The only difference: the backup can also bring back your sticker links.');
	wrap.appendChild(same);

	return wrap;
}

// ---- Message alerts ---------------------------------------------------------
// The owner can paste an https webhook link (ntfy, Bark, Discord...) right here
// instead of editing Cloudflare environment variables. The server checks the
// owner secret on every call and accepts https URLs only.

const NOTIFY_LANGS = ['en', 'zh', 'es', 'fr', 'de'];

function notifyBlock(initialUrl, initialLang) {
	const notifyLang = NOTIFY_LANGS.includes(initialLang) ? initialLang : getCurrentLanguage();
	const wrap = el('div', 'settings-section');
	wrap.id = 'admin-notify-block';
	wrap.appendChild(sectionTitle(t('admin.notify_title', 'Message alerts')));

	const note = el('div', 'settings-item-desc');
	note.textContent = t('admin.notify_desc',
		'Get an instant alert on your phone whenever someone leaves an offline message. Paste an https webhook link from ntfy, Bark or Discord, then send a test notification. Only the node owner can set this; leave it empty to turn alerts off.');
	wrap.appendChild(note);

	// Where does the link come from? Spell it out, step by step.
	const steps = el('details', 'admin-notify-steps');
	steps.open = !initialUrl;
	const stepsSummary = el('summary', 'admin-notify-steps-summary');
	stepsSummary.style.cssText = 'cursor:pointer;font-weight:600;margin:8px 0;';
	stepsSummary.textContent = t('admin.notify_steps_title', 'How to get your alert link (about 3 minutes)');
	steps.appendChild(stepsSummary);
	for (const [key, fallback] of [
		['admin.notify_step1', '1. Install the free ntfy app on your phone (App Store or Google Play).'],
		['admin.notify_step2', '2. In ntfy tap “+” and subscribe to a topic with a name nobody can guess — or press “Generate a random topic” below and subscribe to that name.'],
		['admin.notify_step3', '3. Paste https://ntfy.sh/your-topic-name into the box below and press Save.'],
		['admin.notify_step4', '4. Press “Send test notification”. If your phone buzzes, it works — from now on you are alerted when someone taps your sticker or leaves a note. (Bark or Discord webhook links work too.)']
	]) {
		const line = el('div', 'settings-item-desc admin-notify-step');
		line.textContent = t(key, fallback);
		steps.appendChild(line);
	}
	wrap.appendChild(steps);

	const row = el('div', 'admin-form-row');
	const input = document.createElement('input');
	input.type = 'url';
	input.id = 'admin-notify-url';
	input.value = initialUrl;
	input.placeholder = t('admin.notify_placeholder', 'https://ntfy.sh/your-topic');
	input.maxLength = 512;
	const lab = el('label', 'admin-form-label');
	lab.htmlFor = input.id;
	lab.textContent = t('admin.notify_label', 'Webhook link (https only)');
	row.appendChild(lab);
	row.appendChild(input);
	wrap.appendChild(row);

	const status = el('div', 'settings-item-desc admin-notify-status');
	status.setAttribute('aria-live', 'polite');
	wrap.appendChild(status);

	const actions = el('div', 'nfc-row');
	const save = button(t('admin.notify_save', 'Save'), 'ui-btn-primary');
	const test = button(t('admin.notify_test', 'Send test notification'));
	const generate = button(t('admin.notify_generate', 'Generate a random topic'));
	generate.id = 'admin-notify-generate';
	generate.onclick = () => {
		const bytes = new Uint8Array(10);
		crypto.getRandomValues(bytes);
		const topic = 'nfc-' + Array.from(bytes, (b) => (b % 36).toString(36)).join('');
		input.value = 'https://ntfy.sh/' + topic;
		status.textContent = t('admin.notify_generated', 'Filled in a random topic. Now subscribe to the same topic name in the ntfy app, then press Save.');
	};
	const run = async (isTest) => {
		const url = String(input.value || '').trim();
		const btn = isTest ? test : save;
		btn.disabled = true;
		status.textContent = '';
		try {
			const res = await api('/api/admin/notify', 'POST', isTest
				? { url, test: true, lang: notifyLang }
				: { url, lang: notifyLang });
			if (isTest) {
				status.textContent = t('admin.notify_test_ok', 'Test notification sent — check your phone.');
			} else {
				status.textContent = res.notifyUrl
					? t('admin.notify_saved', 'Alert link saved.')
					: t('admin.notify_cleared', 'Message alerts turned off.');
				guideState.notify = !!res.notifyUrl;
				announceChange();
			}
		} catch (e) {
			status.textContent = e.code === 'bad_url'
				? t('admin.notify_bad_url', 'Enter an https:// webhook link, or leave it empty to turn alerts off.')
				: isTest
					? t('admin.notify_test_fail', 'Test notification could not be delivered. Check the link and try again.')
					: t('admin.notify_failed', 'Could not save the alert link.');
		} finally {
			btn.disabled = false;
		}
	};
	save.onclick = () => run(false);
	test.onclick = () => run(true);
	actions.appendChild(generate);
	actions.appendChild(save);
	actions.appendChild(test);
	wrap.appendChild(actions);

	return wrap;
}

// ---- Security: fingerprint + kill switch ------------------------------------

function securityBlock(state) {
	const wrap = el('div', 'settings-section');
	wrap.appendChild(sectionTitle(t('admin.security', 'Security')));

	const fp = el('div', 'settings-item');
	const fpLabel = el('div', 'settings-item-label');
	const fpTitle = el('div', '');
	fpTitle.textContent = t('admin.fingerprint', 'Node security key fingerprint');
	fpLabel.appendChild(fpTitle);
	const fpDesc = el('div', 'settings-item-desc');
	fpDesc.textContent = state.serverKeyFingerprint || t('admin.fingerprint_unknown', 'not available yet');
	fpLabel.appendChild(fpDesc);
	fp.appendChild(fpLabel);
	wrap.appendChild(fp);

	const fpNote = el('div', 'settings-item-desc');
	fpNote.textContent = t('admin.fingerprint_note',
		'Browsers remember this fingerprint and refuse to connect if it changes. If you redeployed this node and the change is legitimate, use the button below on each device you own.');
	wrap.appendChild(fpNote);

	const retrust = button(t('admin.retrust', 'Trust this node again on this device'));
	retrust.style.marginTop = '8px';
	retrust.onclick = async () => {
		try {
			const res = await fetch('/api/status', { cache: 'no-store' });
			const data = await res.json();
			const fp = data && data.serverKeyFingerprint;
			if (!fp) throw new Error('no fingerprint');
			const configured = String((brand() && brand().pinnedServerKeyFingerprint) || '').trim();
			if (configured && configured !== fp) {
				await showAlert(t('admin.retrust_pin_blocked',
					'This build pins a different fingerprint. Clear pinnedServerKeyFingerprint in brand settings first.'));
				return;
			}
			try { localStorage.setItem('nodecrypt_server_key_fp', fp); } catch (e) { /* private mode */ }
			await showAlert(t('admin.retrust_done', 'This node is trusted again on this device. The page will reload.'));
			window.location.reload();
		} catch (e) {
			await showAlert(t('admin.retrust_failed', 'Could not read the current node key. Check the connection and try again.'));
		}
	};
	wrap.appendChild(retrust);

	const plainRow = el('div', 'settings-item');
	const plainLabel = el('div', 'settings-item-label');
	const plainTitle = el('div', '');
	plainTitle.textContent = t('admin.plain_reports', 'Let reporters attach the exact text');
	plainLabel.appendChild(plainTitle);
	const plainDesc = el('div', 'settings-item-desc');
	plainDesc.textContent = t('admin.plain_reports_desc', 'Off by default. When on, a visitor may choose to send up to 500 characters of the offending message; it is stored unencrypted on your node until you clear reports.');
	plainLabel.appendChild(plainDesc);
	plainRow.appendChild(plainLabel);
	const plainSwitch = document.createElement('label');
	plainSwitch.className = 'switch';
	const plainBox = document.createElement('input');
	plainBox.type = 'checkbox';
	plainBox.checked = !!state.node.allowPlainReports;
	const plainSlider = document.createElement('span');
	plainSlider.className = 'slider';
	plainSwitch.appendChild(plainBox);
	plainSwitch.appendChild(plainSlider);
	plainBox.onchange = async () => {
		plainBox.disabled = true;
		try {
			const res = await api('/api/admin/reports/plain', 'POST', { allow: plainBox.checked });
			state.node.allowPlainReports = !!res.allowPlainReports;
			plainBox.checked = state.node.allowPlainReports;
		} catch (e) {
			plainBox.checked = !plainBox.checked;
			await showAlert(t('admin.save_failed', 'Could not save. Try again.'));
		} finally {
			plainBox.disabled = false;
		}
	};
	plainRow.appendChild(plainSwitch);
	wrap.appendChild(plainRow);

	const kill = el('div', 'settings-item');
	const killLabel = el('div', 'settings-item-label');
	const killTitle = el('div', '');
	killTitle.textContent = t('admin.kill', 'Emergency shut-off');
	killLabel.appendChild(killTitle);
	const killDesc = el('div', 'settings-item-desc');
	killDesc.textContent = state.node.disabled
		? t('admin.kill_on', 'This node is currently switched off. Nobody can connect.')
		: t('admin.kill_desc', 'Disconnects everyone immediately and refuses new connections until you switch it back on.');
	killLabel.appendChild(killDesc);
	kill.appendChild(killLabel);

	const killBtn = button(state.node.disabled ? t('admin.kill_turn_on', 'Turn node back on') : t('admin.kill_btn', 'Shut this node down'));
	killBtn.classList.add(state.node.disabled ? 'ui-btn-neutral' : 'ui-btn-danger');
	killBtn.onclick = async () => {
		const turningOff = !state.node.disabled;
		if (turningOff) {
			const ok = await showConfirm(
				t('admin.kill_confirm', 'Shut this node down now? Everyone is disconnected and nobody can connect until you turn it back on.'),
				{ danger: true }
			);
			if (!ok) return;
		}
		killBtn.disabled = true;
		try {
			const res = await api('/api/admin/disable', 'POST', { disabled: turningOff });
			state.node.disabled = res.disabled;
			killDesc.textContent = res.disabled
				? t('admin.kill_on', 'This node is currently switched off. Nobody can connect.')
				: t('admin.kill_desc', 'Disconnects everyone immediately and refuses new connections until you switch it back on.');
			killBtn.textContent = res.disabled ? t('admin.kill_turn_on', 'Turn node back on') : t('admin.kill_btn', 'Shut this node down');
			killBtn.classList.toggle('ui-btn-neutral', res.disabled);
			killBtn.classList.toggle('ui-btn-danger', !res.disabled);
		} catch (e) {
			await showAlert(t('admin.kill_failed', 'Could not change the node state.'));
		} finally {
			killBtn.disabled = false;
		}
	};
	kill.appendChild(killBtn);
	wrap.appendChild(kill);

	return wrap;
}

// ---- Reports ----------------------------------------------------------------

function reportsBlock(reports) {
	const wrap = el('div', 'settings-section');
	wrap.appendChild(sectionTitle(t('admin.reports', 'Abuse reports')));

	const note = el('div', 'settings-item-desc');
	note.textContent = t('admin.reports_note',
		'Reports contain the room, the time, a fixed reason and a coarse caller address. Exact text appears only when the reporter chose to attach it.');
	wrap.appendChild(note);

	if (!reports.length) {
		const empty = el('div', 'settings-item-desc');
		empty.textContent = t('admin.no_reports', 'No reports.');
		wrap.appendChild(empty);
		return wrap;
	}

	for (const r of reports.slice(0, 20)) {
		const row = el('div', 'settings-item');
		const label = el('div', 'settings-item-label');
		const title = el('div', '');
		title.textContent = '#' + String(r.room || '').slice(0, 12) + ' · ' + new Date(r.ts || 0).toLocaleString();
		label.appendChild(title);
		if (r.reason) {
			const desc = el('div', 'settings-item-desc');
			desc.textContent = t('report.' + r.reason, r.reason);
			label.appendChild(desc);
		}
		if (r.plain) {
			const plain = el('div', 'settings-item-desc');
			plain.textContent = r.plain;
			label.appendChild(plain);
		}
		row.appendChild(label);
		wrap.appendChild(row);
	}

	const clear = button(t('admin.reports_clear', 'Clear all reports'), 'ui-btn-danger');
	clear.onclick = async () => {
		const ok = await showConfirm(t('admin.reports_clear_confirm', 'Delete all stored reports?'), { danger: true });
		if (!ok) return;
		try {
			await api('/api/admin/reports/clear', 'POST', {});
			wrap.querySelectorAll('.settings-item').forEach(n => n.remove());
		} catch (e) {
			await showAlert(t('admin.reports_clear_failed', 'Could not clear the reports.'));
		}
	};
	wrap.appendChild(clear);

	return wrap;
}

// ---- Small DOM helpers ------------------------------------------------------

function el(tag, className) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	return node;
}

function toMinutes(value) {
	if (!value) return null;
	const parts = String(value).split(':');
	if (parts.length !== 2) return null;
	const h = Number(parts[0]); const m = Number(parts[1]);
	return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

function minutesToTime(value) {
	if (value === null || value === undefined) return '';
	const n = Number(value);
	if (!Number.isFinite(n)) return '';
	return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

function sectionTitle(text) {
	const node = el('div', 'settings-section-title');
	node.textContent = text;
	return node;
}

function button(text, variant) {
	const b = document.createElement('button');
	b.type = 'button';
	b.className = 'nfc-copy-btn' + (variant ? ' ' + variant : '');
	b.textContent = text;
	return b;
}

export { isValidTagId, isValidTagKey };
