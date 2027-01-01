// Import DOM utility functions
// 导入 DOM 工具函数
import {
	$,
	$$,
	$id,
	createElement,
	on,
	off,
	addClass,
	removeClass
} from './util.dom.js';

// Import theme utilities
// 导入主题工具函数
import { THEMES, getCurrentTheme, applyTheme } from './util.theme.js';

// Import i18n utilities
// 导入国际化工具函数
import { t, setLanguage, getCurrentLanguage, initI18n, getAvailableLanguages } from './util.i18n.js';

// NFC tap-link block
import { nfcSettingsSectionHtml, bindNfcSettings, injectStyles } from './util.nfc.js';

// Buyer admin panel (branding, tags, reports, kill switch)
import { adminSectionHtml, bindAdminPanel } from './util.admin.js';

// Message in a bottle: self-contained link, available to everyone, even with
// no room open. It never contacts the server.
import { bottleSectionHtml, bindBottleSection } from './util.bottle.js';
import { tagBottleSectionHtml, bindTagBottleSection } from './util.tagbottle.js';
import { escapeHTML } from './util.string.js';
import { getOwnerSecret, isValidOwnerSecret } from './util.roomkeys.js';
import { renderLegalBar } from './util.brand.js';
import { showAlert, showConfirm } from './util.dialog.js';
import { getSavedName } from './util.profile.js';
import {
	createAvatarSVG,
	createOthersViewSVG,
	getAvatarMode,
	setAvatarMode,
	getAvatarGender,
	setAvatarGender,
	getAvatarPhotoIndex,
	nextAvatarPhoto
} from './util.avatar.js';
// Default settings
// 默认设置
const DEFAULT_SETTINGS = {
	notify: false,
	sound: false,
	theme: 'theme1',
	idleMinutes: 30,
	// Only your own avatar is affected. Illustration-first avoids a random
	// name/photo gender mismatch being the first thing a buyer sees.
	avatarMode: 'illustration',
	avatarGender: 'female',
	avatarPhotoIndex: 0
	// 注意：我们不设置默认语言，让系统自动检测浏览器语言
	// Note: We don't set a default language, let the system auto-detect browser language
};

// Load settings from localStorage
// 从 localStorage 加载设置
function loadSettings() {
	let s = localStorage.getItem('settings');
	try {
		s = s ? JSON.parse(s) : {}
	} catch {
		s = {}
	}
	const loaded = {
		...DEFAULT_SETTINGS,
		...s
	};
	// Migrate the old global photo switch: illustration is now the default,
	// and the setting only controls your own avatar.
	if (!Object.prototype.hasOwnProperty.call(s, 'avatarMode')) loaded.avatarMode = 'illustration';
	delete loaded.avatarStyle;
	return loaded;
}

// Save settings to localStorage
// 保存设置到 localStorage
function saveSettings(settings) {
	const {
		notify,
		sound,
		theme,
		language,
		idleMinutes,
		avatarMode,
		avatarGender,
		avatarPhotoIndex
	} = settings;
	localStorage.setItem('settings', JSON.stringify({
		notify,
		sound,
		theme,
		language,
		idleMinutes,
		avatarMode,
		avatarGender,
		avatarPhotoIndex
	}))
}

// Apply settings to the document
// 应用设置到文档
function applySettings(settings) {
	// Initialize i18n with current language setting
	// 根据当前语言设置初始化国际化
	initI18n(settings);
}

// Ask for browser notification permission
// 请求浏览器通知权限
function askNotificationPermission(callback) {
	if (Notification.requestPermission.length === 0) {
		Notification.requestPermission().then(callback)
	} else {
		Notification.requestPermission(callback)
	}
}

// Setup the settings panel UI
// 设置设置面板 UI
function setupSettingsPanel(options = {}) {
	const settingsSidebar = $id('settings-sidebar');
	const settingsContent = $id('settings-content');
	const settingsTitle = $id('settings-title');
	if (!settingsSidebar || !settingsContent) return;

	// The admin/report forms rely on .admin-form-row and .settings-item-desc;
	// inject them even for visitors, who can report but cannot open the NFC panel.
	injectStyles();

	const settings = loadSettings();
	
	// Update settings title
	// 更新设置标题
	if (settingsTitle) {
		settingsTitle.textContent = t('settings.title', 'Settings');
	}// Create settings content HTML
	const activeRoom = typeof window.__ncGetActiveRoom === 'function' ? window.__ncGetActiveRoom() : null;
	const currentName = activeRoom && activeRoom.myUserName ? activeRoom.myUserName : '';
	const storedOwnerSecret = getOwnerSecret();
	const effectiveOwnerSecret = (activeRoom && activeRoom.ownerSecret) || (isValidOwnerSecret(storedOwnerSecret) ? storedOwnerSecret : '');
	// Tag-writing tools are owner-only. Visitors just get the normal preferences.
	// Owner status comes from the server (it checks the owner secret), not from the name typed.
	const isOwner = !!(activeRoom && activeRoom.isOwner) || (!activeRoom && !!effectiveOwnerSecret);
	const initialTab = (isOwner && options && options.tab === 'admin') ? 'admin' : 'general';
	const idleChoices = [[15, '15'], [30, '30'], [60, '60'], [0, null]];
	// Room lifetime is now a free-form number of hours, so a buyer can pick
	// "2 days" or "12 hours" instead of being limited to four presets.
	const ttlHours = Number(activeRoom && activeRoom.ttlHours ? activeRoom.ttlHours : 0);
	settingsContent.innerHTML = `
		${isOwner ? `
		<div class="settings-tabs" role="tablist" aria-label="${escapeHTML(t('settings.title', 'Settings'))}">
			<button type="button" id="settings-tab-general" class="settings-tab-btn ${initialTab === 'general' ? 'active' : ''}" data-settings-tab="general" role="tab" aria-controls="settings-pane-general" aria-selected="${initialTab === 'general' ? 'true' : 'false'}" tabindex="${initialTab === 'general' ? '0' : '-1'}">${t('settings.tab_general', 'Preferences')}</button>
			<button type="button" id="settings-tab-admin" class="settings-tab-btn ${initialTab === 'admin' ? 'active' : ''}" data-settings-tab="admin" role="tab" aria-controls="settings-pane-admin" aria-selected="${initialTab === 'admin' ? 'true' : 'false'}" tabindex="${initialTab === 'admin' ? '0' : '-1'}">${t('settings.tab_admin', 'Node Admin')}</button>
		</div>` : ''}
		<div class="settings-pane" id="settings-pane-general" role="tabpanel" aria-labelledby="settings-tab-general" ${isOwner && initialTab !== 'general' ? 'hidden' : ''}>
		<div class="settings-section">
			<div class="settings-section-title">${t('settings.profile', 'Your profile')}</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.display_name', 'Display name')}</div>
					<div class="settings-item-desc">${t('settings.display_name_desc', 'Shown to everyone in this room.')}</div>
				</div>
			</div>
			<div class="display-name-editor">
				<input type="text" id="settings-display-name" maxlength="15" value="${escapeHTML(currentName)}" placeholder="${escapeHTML(t('settings.display_name_placeholder', 'e.g. Alex'))}" autocomplete="off">
				<button type="button" id="settings-display-name-save" class="ui-btn-primary">${t('settings.display_name_save', 'Save')}</button>
			</div>
			<div class="settings-item avatar-self-item" style="margin-top:14px">
				<span class="avatar avatar-self-preview" data-avatar-name="__self__" data-avatar-preview="self"></span>
				<div class="settings-item-label">
					<div>${t('settings.my_avatar', 'My avatar')}</div>
					<div id="settings-avatar-note" class="settings-item-desc">${t('settings.my_avatar_desc', 'Only your own avatar changes here. Other people get an illustration generated from their nickname.')}</div>
				</div>
				<span class="avatar avatar-others-preview" data-avatar-preview="others" hidden></span>
			</div>
			<div class="avatar-choice-group" role="group" aria-label="${t('settings.my_avatar', 'My avatar')}">
				<button type="button" class="avatar-choice" data-avatar-mode="illustration">${t('settings.avatar_illustration', 'Illustration')}</button>
				<button type="button" class="avatar-choice" data-avatar-mode="photo">${t('settings.avatar_photo', 'Sample photo')}</button>
			</div>
			<div class="avatar-photo-tools" id="settings-avatar-photo-tools" hidden>
				<button type="button" class="avatar-choice" data-avatar-gender="female">${t('settings.avatar_female', 'Female')}</button>
				<button type="button" class="avatar-choice" data-avatar-gender="male">${t('settings.avatar_male', 'Male')}</button>
				<button type="button" class="avatar-choice avatar-shuffle" id="settings-avatar-shuffle">${t('settings.avatar_shuffle', 'Shuffle')}</button>
			</div>
			<div class="settings-item-desc avatar-license-note">${t('settings.avatar_license_note', 'Sample photos are AI-generated and do not represent real users. Bundled locally; no external requests.')}</div>
		</div>

		<div class="settings-section">
			<div class="settings-section-title">${t('settings.notification', 'Notification Settings')}</div>
			<div class="settings-item-desc">${t('settings.notify_exclusive_desc', 'Turning on one automatically turns off the other.')}</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.desktop_notifications', 'Desktop Notifications')}</div>
				</div>
				<label class="switch">
					<input type="checkbox" id="settings-notify" ${settings.notify ? 'checked' : ''}>
					<span class="slider"></span>
				</label>
			</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.sound_notifications', 'Sound Notifications')}</div>
				</div>
				<label class="switch">
					<input type="checkbox" id="settings-sound" ${settings.sound ? 'checked' : ''}>
					<span class="slider"></span>
				</label>
			</div>
		</div>
				<div class="settings-section">
			<div class="settings-section-title">${t('settings.language', 'Language Settings')}</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.language_switch', 'Language')}</div>
				</div>
				<div class="language-selector">
					<select id="settings-language" class="language-select">
						${getAvailableLanguages().map(lang => `<option value="${lang.code}" ${settings.language === lang.code ? 'selected' : ''}>${lang.flag} ${escapeHTML(lang.name)}</option>`).join('')}
					</select>
				</div>
			</div>
		</div>
		
		<div class="settings-section">
			<div class="settings-section-title">${t('settings.theme', 'Theme Settings')}</div>
			<div class="theme-selector" id="theme-selector">
				${THEMES.map(theme => `
					<div class="theme-item ${settings.theme === theme.id ? 'active' : ''}" data-theme-id="${theme.id}" style="background: ${theme.background}; background-size: cover; background-position: center;">
					</div>
				`).join('')}
			</div>
		</div>

		<div class="settings-section">
			<div class="settings-section-title">${t('settings.privacy', 'Privacy')}</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.idle_exit', 'Auto sign-out')}</div>
					<div class="settings-item-desc">${t('settings.idle_exit_desc', 'Leave all rooms after this long without activity.')}</div>
				</div>
				<div class="language-selector">
					<select id="settings-idle" class="language-select">
						${idleChoices.map(([v, n]) => `<option value="${v}" ${Number(settings.idleMinutes) === v ? 'selected' : ''}>${n ? t('settings.minutes', '{n} minutes').replace('{n}', n) : t('settings.off', 'Off')}</option>`).join('')}
					</select>
				</div>
			</div>
		</div>

		${bottleSectionHtml()}

		${activeRoom && activeRoom.tag && activeRoom.tag.tagId && activeRoom.tag.tagKey ? tagBottleSectionHtml() : ''}

		<div class="settings-section">
			<div class="settings-section-title">${t('settings.report', 'Report a problem')}</div>
			<div class="settings-item-desc">${t('settings.report_desc', 'Report this room to the node owner. Only a fixed reason and the time are sent by default.')}</div>
			<div class="admin-form-row" style="margin-top:10px">
				<label class="admin-form-label" for="settings-report-reason">${t('report.reason', 'Reason')}</label>
				<select id="settings-report-reason" class="language-select">
					<option value="harassment">${t('report.harassment', 'Harassment')}</option>
					<option value="advertising">${t('report.advertising', 'Advertising')}</option>
					<option value="illegal">${t('report.illegal', 'Illegal content')}</option>
					<option value="other">${t('report.other', 'Other')}</option>
				</select>
				<div id="settings-report-plain-wrap" hidden>
					<label class="settings-item-desc settings-check" >
						<input type="checkbox" id="settings-report-attach">
						${t('report.attach', 'Attach the exact text (optional, stored in clear text)')}
					</label>
					<label class="admin-form-label" for="settings-report-plain">${t('report.plain', 'Exact text')}</label>
					<textarea id="settings-report-plain" class="bottle-field" maxlength="500" placeholder="${t('report.plain_placeholder', 'Only fill this if you want the owner to see the exact text.')}"></textarea>
				</div>
				<button type="button" id="settings-report" class="nfc-copy-btn admin-form-full ui-btn-neutral">${t('settings.report_btn', 'Report')}</button>
			</div>
		</div>
		</div>
		${isOwner ? `<div class="settings-pane" id="settings-pane-admin" role="tabpanel" aria-labelledby="settings-tab-admin" ${initialTab !== 'admin' ? 'hidden' : ''}>` : ''}
		${isOwner && activeRoom ? `
		<div class="settings-section">
			<div class="settings-section-title">${t('settings.room_controls', 'Room controls (owner)')}</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.block_share', 'Block members from sharing the link')}</div>
					<div class="settings-item-desc">${t('settings.block_share_desc', 'Hides the Share button. Anyone who already has the link can still use it.')}</div>
				</div>
				<label class="switch">
					<input type="checkbox" id="settings-noshare" ${activeRoom.noShare ? 'checked' : ''}>
					<span class="slider"></span>
				</label>
			</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.room_lifetime', 'Room lifetime')}</div>
					<div class="settings-item-desc">${t('settings.room_lifetime_desc', 'After everyone has left, the link stops working after this long. You can always get back in.')} ${t('settings.hours', 'hours (0 = never)')}</div>
				</div>
				<input type="number" id="settings-ttl" class="ui-field" min="0" max="8760" step="1" value="${ttlHours}" placeholder="24">
			</div>
			<div class="settings-item">
				<div class="settings-item-label">
					<div>${t('settings.close_room', 'Close room')}</div>
					<div class="settings-item-desc">${t('settings.close_room_desc', 'Disconnects everyone now. The link stays closed until you open the room again.')}</div>
				</div>
				<button type="button" id="settings-close-room" class="nfc-copy-btn ui-btn-danger">${t('settings.close_room_btn', 'Close')}</button>
			</div>
		</div>` : ''}

		${isOwner ? adminSectionHtml() : ''}
		${isOwner ? `<details class="settings-section admin-legacy-nfc"><summary class="admin-advanced-summary"><strong class="admin-advanced-summary-title">${t('admin.legacy_nfc_title', 'Classic room link')}</strong><span class="admin-advanced-summary-hint">${t('admin.legacy_nfc_hint', 'Only for rooms you create by hand. Your stickers are under “Stickers” above.')}</span></summary>${nfcSettingsSectionHtml()}</details>` : ''}
		${isOwner ? '</div>' : ''}
		<div class="brand-legal-bar settings-legal-footer" id="settings-legal-bar"></div>
	`;	const notifyCheckbox = $('#settings-notify', settingsContent);
	const soundCheckbox = $('#settings-sound', settingsContent);
	const languageSelect = $('#settings-language', settingsContent);

	// Idle sign-out
	const idleSelect = $('#settings-idle', settingsContent);
	if (idleSelect) {
		on(idleSelect, 'change', e => {
			settings.idleMinutes = Number(e.target.value);
			saveSettings(settings);
		});
	}

	// Owner room controls (the server verifies the owner secret on each action)
	if (isOwner && activeRoom && activeRoom.chat) {
		const noShare = $('#settings-noshare', settingsContent);
		const ttl = $('#settings-ttl', settingsContent);
		const closeBtn = $('#settings-close-room', settingsContent);
		if (noShare) on(noShare, 'change', e => activeRoom.chat.sendOwnerOp('noshare', e.target.checked));
		if (ttl) on(ttl, 'change', e => {
			const v = Math.max(0, Math.min(8760, Math.round(Number(e.target.value) || 0)));
			e.target.value = String(v);
			activeRoom.chat.sendOwnerOp('ttl', v);
		});
		if (closeBtn) on(closeBtn, 'click', async () => {
			const ok = await showConfirm(
				t('settings.close_room_confirm', 'Close this room for everyone, including you?'),
				{ danger: true }
			);
			if (ok) activeRoom.chat.sendOwnerOp('close', true);
		});
	}

	// Bind the NFC tap-link copy button
	// 绑定 NFC 链接复制按钮

	// Buyer admin panel: only rendered for the owner, and the server re-checks
	// the owner secret on every request.
	if (isOwner) {
		bindAdminPanel(settingsContent, effectiveOwnerSecret);
		bindNfcSettings(settingsContent);
		const tabBtns = $$('[data-settings-tab]', settingsContent);
		const activateTab = (target, focusBtn) => {
			tabBtns.forEach(b => {
				const active = b.dataset.settingsTab === target;
				b.classList.toggle('active', active);
				b.setAttribute('aria-selected', active ? 'true' : 'false');
				b.setAttribute('tabindex', active ? '0' : '-1');
				if (active && focusBtn) b.focus();
			});
			const genPane = $('#settings-pane-general', settingsContent);
			const admPane = $('#settings-pane-admin', settingsContent);
			if (genPane) genPane.hidden = target !== 'general';
			if (admPane) admPane.hidden = target !== 'admin';
		};
		tabBtns.forEach((tabBtn, idx) => {
			on(tabBtn, 'click', () => activateTab(tabBtn.dataset.settingsTab, false));
			on(tabBtn, 'keydown', (e) => {
				let nextIdx = -1;
				if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
				else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
				else if (e.key === 'Home') nextIdx = 0;
				else if (e.key === 'End') nextIdx = tabBtns.length - 1;
				if (nextIdx >= 0) {
					e.preventDefault();
					activateTab(tabBtns[nextIdx].dataset.settingsTab, true);
				}
			});
		});
	}
	renderLegalBar($('#settings-legal-bar', settingsContent));

	// Bottles need no room and no owner, so this is bound for everyone.
	bindBottleSection(settingsContent);
	bindTagBottleSection(settingsContent, activeRoom);

	// Report button: available to everyone, including visitors. It sends only
	// metadata, never message content.
	const reportBtn = $('#settings-report', settingsContent);
	// The exact-text option only exists when the node owner has allowed it.
	const plainWrap = $('#settings-report-plain-wrap', settingsContent);
	if (plainWrap) {
		fetch('/api/status', { cache: 'no-store' })
			.then(r => r.json())
			.then(d => { if (d && d.allowPlainReports) plainWrap.hidden = false; })
			.catch(() => { /* stays hidden */ });
	}
	if (reportBtn) {
		on(reportBtn, 'click', async () => {
			const rd = typeof window.__ncGetActiveRoom === 'function' ? window.__ncGetActiveRoom() : null;
			if (!rd || !rd.roomName) {
				await showAlert(t('settings.report_no_room', 'Open a room first.'));
				return;
			}
			reportBtn.disabled = true;
			try {
				const reasonSel = $('#settings-report-reason', settingsContent);
				const attach = $('#settings-report-attach', settingsContent);
				const plain = $('#settings-report-plain', settingsContent);
				const res = await fetch('/api/report', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						room: rd.roomName,
						reason: reasonSel ? reasonSel.value : 'other',
						attachPlain: !!(attach && attach.checked),
						plain: attach && attach.checked && plain ? plain.value : ''
					})
				});
				const data = await res.json().catch(() => null);
				if (res.ok && data && data.ok) {
					reportBtn.textContent = t('settings.report_sent', 'Reported');
				} else if (res.status === 429) {
					reportBtn.textContent = t('settings.report_wait', 'Already reported — try later');
				} else {
					reportBtn.textContent = t('settings.report_failed', 'Could not report');
				}
			} catch (e) {
				reportBtn.textContent = t('settings.report_failed', 'Could not report');
			} finally {
				setTimeout(() => {
					reportBtn.disabled = false;
					reportBtn.textContent = t('settings.report_btn', 'Report');
				}, 2500);
			}
		});
	}

	// Display name editor — works for tap-in guests too.
	const nameInput = $('#settings-display-name', settingsContent);
	const nameSave = $('#settings-display-name-save', settingsContent);
	if (nameInput && nameSave && typeof window.__ncRenameSelf === 'function') {
		const saveName = () => {
			if (!window.__ncRenameSelf(nameInput.value)) return;
			nameSave.textContent = t('settings.display_name_saved', 'Saved');
			setTimeout(() => {
				nameSave.textContent = t('settings.display_name_save', 'Save');
			}, 1500);
		};
		on(nameSave, 'click', saveName);
		on(nameInput, 'keydown', e => {
			if (e.key === 'Enter') {
				e.preventDefault();
				saveName();
			}
		});
	}

	// My-avatar controls: mode + gender + shuffle. Only your own avatar changes.
	// 我的头像控制：风格 + 性别 + 换一张。只影响自己的头像。
	const updateAvatarUI = () => {
		const mode = getAvatarMode();
		const gender = getAvatarGender();
		$$('[data-avatar-mode]', settingsContent).forEach(btn => {
			btn.classList.toggle('active', btn.dataset.avatarMode === mode);
		});
		$$('[data-avatar-gender]', settingsContent).forEach(btn => {
			btn.classList.toggle('active', btn.dataset.avatarGender === gender);
		});
		const photoTools = $('#settings-avatar-photo-tools', settingsContent);
		if (photoTools) photoTools.hidden = mode !== 'photo';
		const others = $('.avatar-others-preview', settingsContent);
		const avatarNote = $('#settings-avatar-note', settingsContent);
		if (others) {
			// Photos never leave this device: show what other people will see.
			others.hidden = mode !== 'photo';
			if (mode === 'photo') {
				const shownName = (activeRoom && activeRoom.myUserName) || getSavedName() || 'Guest';
				others.innerHTML = createOthersViewSVG(shownName).replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
			}
		}
		if (avatarNote) {
			avatarNote.textContent = mode === 'photo'
				? t('settings.avatar_photo_note', 'Photos stay on this device only. Other people see the illustration generated from your nickname (preview on the right).')
				: t('settings.my_avatar_desc', 'Only your own avatar changes here. Other people get an illustration generated from their nickname.');
		}
		const preview = $('.avatar-self-preview', settingsContent);
		if (preview) {
			preview.innerHTML = createAvatarSVG('__self__').replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
		}
	};
	const syncAvatarSettings = () => {
		settings.avatarMode = getAvatarMode();
		settings.avatarGender = getAvatarGender();
		settings.avatarPhotoIndex = getAvatarPhotoIndex();
		saveSettings(settings);
		updateAvatarUI();
		window.dispatchEvent(new CustomEvent('avatarStyleChange'));
	};
	updateAvatarUI();

	$$('[data-avatar-mode]', settingsContent).forEach(btn => {
		on(btn, 'click', () => {
			setAvatarMode(btn.dataset.avatarMode);
			syncAvatarSettings();
		});
	});
	$$('[data-avatar-gender]', settingsContent).forEach(btn => {
		on(btn, 'click', () => {
			setAvatarGender(btn.dataset.avatarGender);
			syncAvatarSettings();
		});
	});
	const shuffleBtn = $('#settings-avatar-shuffle', settingsContent);
	if (shuffleBtn) on(shuffleBtn, 'click', () => {
		nextAvatarPhoto();
		syncAvatarSettings();
	});
	

	// Language select event handler
	// 语言选择事件处理
	on(languageSelect, 'change', e => {
		const newLanguage = e.target.value;
		settings.language = newLanguage;
		
		// Set language immediately
		// 立即设置语言
		setLanguage(newLanguage);
		
		// Save settings
		// 保存设置
		saveSettings(settings);
		applySettings(settings);
		
		// Refresh the settings panel to show updated translations
		// 刷新设置面板以显示更新的翻译
		setTimeout(() => {
			setupSettingsPanel(options);
		}, 100);
	});
	
	on(notifyCheckbox, 'change', e => {
		const checked = e.target.checked;
		if (checked) {
			if (!('Notification' in window)) {
				showAlert(t('settings.notify_unsupported', 'Notifications are not supported by this browser.'));
				e.target.checked = false;
				return
			}
			askNotificationPermission(permission => {
				if (permission === 'granted') {
					settings.notify = true;
					settings.sound = false;
					if (soundCheckbox) soundCheckbox.checked = false;
					saveSettings(settings);
					applySettings(settings);					// 防止重复通知，添加一个标志位
					if (!settingsSidebar._notificationShown) {
						new Notification('Notifications enabled', {
							body: 'You will receive alerts here.'
						});
						settingsSidebar._notificationShown = true; // 设置标志位
					}
				} else {
					settings.notify = false;
					e.target.checked = false;
					saveSettings(settings);
					applySettings(settings);
					showAlert(t('settings.notify_denied', 'Allow notifications in your browser settings to use this option.'))
				}
			})
		} else {
			settings.notify = false;
			saveSettings(settings);
			applySettings(settings);			// 重置标志位
			if (settingsSidebar._notificationShown) {
				settingsSidebar._notificationShown = false;
			}
		}
	});	on(soundCheckbox, 'change', e => {
		settings.sound = e.target.checked;
		if (settings.sound) {
			settings.notify = false;
			if (notifyCheckbox) notifyCheckbox.checked = false;
		}
		saveSettings(settings);
		applySettings(settings)
	});
	// Theme selection event handlers
	// 主题选择事件处理
	const themeSelector = $('#theme-selector', settingsContent);
	if (themeSelector) {
		// Custom scrolling functionality
		// 自定义滚动功能
		let isDragging = false;
		let startX = 0;
		let scrollLeft = 0;

		// Mouse wheel scrolling (vertical -> horizontal)
		// 鼠标滚轮滚动（垂直转水平）
		on(themeSelector, 'wheel', e => {
			e.preventDefault();
			const scrollAmount = e.deltaY * 0.5; // Adjust scroll sensitivity
			themeSelector.scrollLeft += scrollAmount;
		});
		// Mouse drag scrolling
		// 鼠标拖拽滚动
		let dragStartTime = 0;
		let hasDragged = false;
		
		on(themeSelector, 'mousedown', e => {
			isDragging = true;
			hasDragged = false;
			dragStartTime = Date.now();
			startX = e.pageX - themeSelector.offsetLeft;
			scrollLeft = themeSelector.scrollLeft;
			themeSelector.classList.add('dragging');
			e.preventDefault(); // Prevent text selection
		});
		on(document, 'mousemove', e => {
			if (!isDragging) return;
			e.preventDefault();
			const x = e.pageX - themeSelector.offsetLeft;
			const walk = (x - startX) * 2; // Scroll speed multiplier
			const moved = Math.abs(walk);
			
			// If moved more than 5px, consider it a drag
			if (moved > 5) {
				hasDragged = true;
			}
			
			themeSelector.scrollLeft = scrollLeft - walk;
		});

		on(document, 'mouseup', () => {
			if (isDragging) {
				isDragging = false;
				themeSelector.classList.remove('dragging');
			}
		});
		// Touch support for mobile
		// 移动端触摸支持
		let touchStartX = 0;
		let touchScrollLeft = 0;
		let touchStartTime = 0;
		let touchHasMoved = false;

		on(themeSelector, 'touchstart', e => {
			touchStartX = e.touches[0].clientX;
			touchScrollLeft = themeSelector.scrollLeft;
			touchStartTime = Date.now();
			touchHasMoved = false;
		});

		on(themeSelector, 'touchmove', e => {
			e.preventDefault();
			const touchX = e.touches[0].clientX;
			const walk = (touchStartX - touchX) * 1.5; // Touch scroll sensitivity
			
			// If moved more than 10px, consider it a swipe
			if (Math.abs(walk) > 10) {
				touchHasMoved = true;
			}
			
			themeSelector.scrollLeft = touchScrollLeft + walk;
		});

		// Handle touch end for theme selection
		// 处理触摸结束的主题选择
		on(themeSelector, 'touchend', e => {
			// If user swiped, don't trigger theme selection
			// 如果用户滑动过，不触发主题选择
			if (touchHasMoved) {
				touchHasMoved = false;
				return;
			}
			
			// Check if it was a quick tap
			// 检查是否是快速点击
			const tapDuration = Date.now() - touchStartTime;
			if (tapDuration > 300) {
				return;
			}
			
			const themeItem = e.target.closest('.theme-item');
			if (themeItem) {
				const themeId = themeItem.dataset.themeId;
				if (themeId && themeId !== settings.theme) {
					// Update active state
					$$('.theme-item', themeSelector).forEach(item => {
						item.classList.remove('active');
					});
					themeItem.classList.add('active');
					
					// Apply theme and save settings
					settings.theme = themeId;
					applyTheme(themeId);
					saveSettings(settings);
				}
			}
		});
		// Theme selection click handler
		// 主题选择点击处理器
		on(themeSelector, 'click', e => {
			// If user just dragged, don't trigger theme selection
			// 如果用户刚刚拖拽过，不触发主题选择
			if (hasDragged) {
				hasDragged = false;
				return;
			}
			
			// Also check if it was a quick click (less than 200ms and minimal movement)
			// 同时检查是否是快速点击（少于200ms且移动很少）
			const clickDuration = Date.now() - dragStartTime;
			if (clickDuration > 200) {
				return;
			}
			
			const themeItem = e.target.closest('.theme-item');
			if (themeItem) {
				const themeId = themeItem.dataset.themeId;
				if (themeId && themeId !== settings.theme) {
					// Update active state
					$$('.theme-item', themeSelector).forEach(item => {
						item.classList.remove('active');
					});
					themeItem.classList.add('active');
					
					// Apply theme and save settings
					settings.theme = themeId;
					applyTheme(themeId);
					saveSettings(settings);
				}
			}
		});
	}
}

// Check if device is mobile
function isMobile() {
	return window.innerWidth <= 768;
}

// Open the settings panel
// 打开设置面板
function openSettingsPanel(options = {}) {
	const settingsSidebar = $id('settings-sidebar');
	const sidebar = $id('sidebar');
	const sidebarMask = $id('mobile-sidebar-mask');
	const chatContainer = $id('chat-container');
	const loginContainer = $id('login-container');
	
	if (!settingsSidebar || !sidebar) return;
	if (chatContainer && chatContainer.style.display === 'none') {
		settingsSidebar._openedFromLogin = true;
		if (loginContainer) loginContainer.style.display = 'none';
		chatContainer.style.display = '';
	} else {
		settingsSidebar._openedFromLogin = false;
	}
	// Opened from the unboxing page there is no room behind it: show it as a
	// full page instead of a flyout over an empty chat.
	settingsSidebar.classList.toggle('settings-fullpage', !!settingsSidebar._openedFromLogin);
	
	if (isMobile()) {
		// Mobile: hide main sidebar and show settings sidebar with mask
		sidebar.classList.remove('mobile-open');
		settingsSidebar.style.display = 'flex';
		// Force reflow then add animation class
		settingsSidebar.offsetHeight;
		settingsSidebar.classList.add('mobile-open');
		if (sidebarMask) {
			sidebarMask.classList.add('active');
		}	} else {
		// Desktop: show settings sidebar as overlay with slide animation
		settingsSidebar.style.display = 'flex';
		// Force reflow then slide in
		settingsSidebar.offsetHeight;
		settingsSidebar.classList.add('open');
		// Keep main sidebar visible - settings sidebar is an overlay
	}
	
	// Setup settings content
	setupSettingsPanel(options);
}

// Close the settings panel
// 关闭设置面板
function closeSettingsPanel() {
	const settingsSidebar = $id('settings-sidebar');
	const sidebarMask = $id('mobile-sidebar-mask'); // mobile-sidebar-mask is used for settings on mobile

	if (!settingsSidebar) return;

	const restoreLoginIfNeeded = () => {
		settingsSidebar.classList.remove('settings-fullpage');
		if (settingsSidebar._openedFromLogin && (typeof window.__ncHasRooms !== 'function' || !window.__ncHasRooms())) {
			const chatContainer = $id('chat-container');
			const loginContainer = $id('login-container');
			if (chatContainer) chatContainer.style.display = 'none';
			if (loginContainer) loginContainer.style.display = '';
			settingsSidebar._openedFromLogin = false;
		}
	};
	const animationEnded = () => {
		settingsSidebar.style.display = 'none';
		restoreLoginIfNeeded();
		settingsSidebar.classList.remove('settings-fullpage');
		settingsSidebar.removeEventListener('transitionend', animationEnded);
	};

	if (isMobile()) {
		settingsSidebar.classList.remove('mobile-open');
		if (sidebarMask) {
			sidebarMask.classList.remove('active');
		}
		// Listen for transition end to set display none
		settingsSidebar.addEventListener('transitionend', animationEnded);
		// Fallback if transitionend doesn't fire (e.g., if no transition is defined or display:none is set too early by other means)
		setTimeout(() => {
			if (!settingsSidebar.classList.contains('mobile-open')) { // check if it wasn't reopened
				settingsSidebar.style.display = 'none';
				restoreLoginIfNeeded();
			}
		}, 350); // Slightly longer than CSS transition
	} else {
		settingsSidebar.classList.remove('open');
		// Listen for transition end to set display none
		settingsSidebar.addEventListener('transitionend', animationEnded);
		// Fallback
		setTimeout(() => {
			if (!settingsSidebar.classList.contains('open')) { // check if it wasn't reopened
				settingsSidebar.style.display = 'none';
				restoreLoginIfNeeded();
			}
		}, 350);
	}
}

// Initialize settings on page load
// 页面加载时初始化设置
function initSettings() {
	const settings = loadSettings();
	applySettings(settings);
	
	// Apply theme from settings
	// 从设置中应用主题
	if (settings.theme) {
		applyTheme(settings.theme);
	}
	
	// Listen for language change events to update UI
	// 监听语言变更事件以更新UI
	window.addEventListener('languageChange', () => {
		// Update settings title if settings panel is open
		// 如果设置面板已打开，更新设置标题
		const settingsTitle = $id('settings-title');
		if (settingsTitle) {
			settingsTitle.textContent = t('settings.title', 'Settings');
		}
	});
}

// Maximum notification text length
// 通知文本最大长度
const MAX_NOTIFY_TEXT_LEN = 100;

// Truncate text for notifications
// 截断通知文本
function truncateText(text) {
	return text.length > MAX_NOTIFY_TEXT_LEN ? text.slice(0, MAX_NOTIFY_TEXT_LEN) + '...' : text
}

// Play sound notification
// 播放声音通知
function playSoundNotification() {
	try {
		const ctx = new(window.AudioContext || window.webkitAudioContext)();
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.frequency.value = 1000;
		osc.connect(gain);
		gain.connect(ctx.destination);
		osc.start();
		gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.5);
		setTimeout(() => {
			osc.stop();
			ctx.close()
		}, 600)
	} catch (e) {
		console.error('Sound notification failed', e)
	}
}

// Show desktop notification
// 显示桌面通知
function showDesktopNotification(roomName, text, msgType, sender) {
	if (!('Notification' in window) || Notification.permission !== 'granted') return;
	let body;
	const senderPrefix = sender ? `${sender}: ` : '';	if (msgType === 'image' || msgType === 'private image') {
		body = `${senderPrefix}${t('notification.image', '[image]')}`;
		if (msgType === 'private image') {
			body = `${t('notification.private', '(Private)')} ${body}`
		}
	} else if (msgType === 'text' || msgType === 'private text') {
		body = `${senderPrefix}${truncateText(text)}`;
		if (msgType === 'private text') {
			body = `${t('notification.private', '(Private)')} ${body}`
		}
	} else {
		body = truncateText(text)
	}
	new Notification(`#${roomName}`, {
		body
	})
}

// Notify message entry point
// 通知消息主入口
export function notifyMessage(roomName, msgType, text, sender) {
	const settings = loadSettings();
	if (settings.notify) {
		showDesktopNotification(roomName, text, msgType, sender)
	} else if (settings.sound) {
		playSoundNotification()
	}
}
if (typeof window !== 'undefined') {
	window.__ncOpenAdminSettings = () => openSettingsPanel({ tab: 'admin' });
}
export {
	openSettingsPanel,
	closeSettingsPanel,
	initSettings
};