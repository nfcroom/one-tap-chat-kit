// Themed in-app dialogs. Replaces native alert()/confirm() popups so every
// message uses the same light SaaS card, radius, shadow and accent buttons.
// 统一主题弹窗：替代浏览器原生 alert()/confirm()，保持与界面一致的浅色卡片风格。
import { t } from './util.i18n.js';
import { escapeHTML } from './util.string.js';

let activeDialog = null;
let activeCleanup = null;

function removeActiveDialog() {
	if (activeCleanup) {
		activeCleanup();
		activeCleanup = null;
	}
	if (activeDialog) {
		activeDialog.remove();
		activeDialog = null;
	}
}

function buildDialog({ title, message, confirmText, cancelText, danger, showCancel }) {
	removeActiveDialog();
	const overlay = document.createElement('div');
	overlay.className = 'app-dialog-overlay';
	overlay.innerHTML = `
		<div class="app-dialog" role="dialog" aria-modal="true" aria-labelledby="app-dialog-title">
			<div class="app-dialog-icon${danger ? ' is-danger' : ''}" aria-hidden="true">${danger ? '!' : 'i'}</div>
			<h3 id="app-dialog-title">${escapeHTML(title)}</h3>
			<p class="app-dialog-message">${escapeHTML(message)}</p>
			<div class="app-dialog-actions">
				${showCancel ? `<button type="button" class="app-dialog-btn app-dialog-btn-secondary" data-dialog-cancel>${escapeHTML(cancelText)}</button>` : ''}
				<button type="button" class="app-dialog-btn app-dialog-btn-primary${danger ? ' is-danger' : ''}" data-dialog-confirm>${escapeHTML(confirmText)}</button>
			</div>
		</div>`;
	document.body.appendChild(overlay);
	activeDialog = overlay;
	requestAnimationFrame(() => overlay.classList.add('show'));
	return overlay;
}

function bindDialog(overlay, finish) {
	const confirmBtn = overlay.querySelector('[data-dialog-confirm]');
	const cancelBtn = overlay.querySelector('[data-dialog-cancel]');
	const onKey = e => {
		if (e.key === 'Escape') {
			e.preventDefault();
			finish(false);
		}
	};
	confirmBtn?.addEventListener('click', () => finish(true));
	cancelBtn?.addEventListener('click', () => finish(false));
	overlay.addEventListener('mousedown', e => {
		if (e.target === overlay) finish(false);
	});
	document.addEventListener('keydown', onKey);
	confirmBtn?.focus();
	return () => document.removeEventListener('keydown', onKey);
}

/** Show a themed confirmation dialog. Returns true only on Confirm. */
export function showConfirm(message, options = {}) {
	return new Promise(resolve => {
		const overlay = buildDialog({
			title: options.title ?? t('dialog.confirm', 'Please confirm'),
			message,
			confirmText: options.confirmText ?? t('dialog.ok', 'OK'),
			cancelText: options.cancelText ?? t('dialog.cancel', 'Cancel'),
			danger: !!options.danger,
			showCancel: true
		});
		let cleanup = () => {};
		const finish = value => {
			cleanup();
			if (activeDialog === overlay) removeActiveDialog();
			resolve(value);
		};
		cleanup = bindDialog(overlay, finish);
		activeCleanup = cleanup;
	});
}

/** Show a themed notice dialog. Returns a resolved Promise. */
export function showAlert(message, options = {}) {
	return new Promise(resolve => {
		const overlay = buildDialog({
			title: options.title ?? t('dialog.notice', 'Notice'),
			message,
			confirmText: options.confirmText ?? t('dialog.ok', 'OK'),
			cancelText: '',
			danger: false,
			showCancel: false
		});
		let cleanup = () => {};
		const finish = () => {
			cleanup();
			if (activeDialog === overlay) removeActiveDialog();
			resolve();
		};
		cleanup = bindDialog(overlay, finish);
		activeCleanup = cleanup;
	});
}
