// Room management logic for NodeCrypt web client
// NodeCrypt 网页客户端的房间管理逻辑

import { saveName } from './util.profile.js';
import {
	createAvatarSVG
} from './util.avatar.js';
import {
	renderChatArea,
	addSystemMsg,
	addOtherMsg,
	updateChatInputStyle
} from './chat.js';
import {
	renderMainHeader,
	renderUserList
} from './ui.js';
import {
	escapeHTML
} from './util.string.js';
import {
	deriveRoomMaterial, sealMail, openMail, MAILBOX_MIN_PASSWORD,
	getOwnerSecret, saveOwnerSecret, newOwnerSecret, isValidOwnerSecret, getDeviceId
} from './util.roomkeys.js';
import { deriveTagRoom, deriveTagProof, deriveTagKey } from './util.tags.js';
import { hasMasterSeed, getMasterSeed } from './util.seed.js';
import {
	$id,
	createElement
} from './util.dom.js';
import { t } from './util.i18n.js';
let roomsData = [];
let activeRoomIndex = -1;

// Get a new room data object
// 获取一个新的房间数据对象
export function getNewRoomData() {
	return {
		roomName: '',
		userList: [],
		userMap: {},
		myId: null,
		myUserName: '',
		chat: null,
		messages: [],
		prevUserList: [],
		knownUserIds: new Set(),
		unreadCount: 0,
		privateChatTargetId: null,
		privateChatTargetName: null
	}
}

// Switch to another room by index
// 切换到指定索引的房间
export function switchRoom(index) {
	if (index < 0 || index >= roomsData.length) return;
	activeRoomIndex = index;
	const rd = roomsData[index];
	if (typeof rd.unreadCount === 'number') rd.unreadCount = 0;
	const sidebarUsername = document.getElementById('sidebar-username');
	if (sidebarUsername) sidebarUsername.textContent = rd.myUserName;
	setSidebarAvatar(rd.myUserName);
	renderRooms(index);
	renderMainHeader();
	renderUserList(false);
	renderChatArea();
	updateChatInputStyle()
}

// Set the sidebar avatar
// 设置侧边栏头像
export function setSidebarAvatar(userName) {
	if (!userName) return;
	const svg = createAvatarSVG(userName, true);
	const el = $id('sidebar-user-avatar');
	if (el) {
		el.setAttribute('data-avatar-name', userName);
		el.setAttribute('data-avatar-self', 'true');
		const cleanSvg = svg.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
		el.innerHTML = cleanSvg
	}
}

// Render the room list
// 渲染房间列表
export function renderRooms(activeId = 0) {
	const roomList = $id('room-list');
	roomList.innerHTML = '';
	roomsData.forEach((rd, i) => {
		const div = createElement('div', {
			class: 'room' + (i === activeId ? ' active' : ''),
			onclick: () => switchRoom(i)
		});
		const safeRoomName = escapeHTML(rd.roomName);
		let unreadHtml = '';
		if (rd.unreadCount && i !== activeId) {
			unreadHtml = `<span class="room-unread-badge">${rd.unreadCount>99?'99+':rd.unreadCount}</span>`
		}
		div.innerHTML = `<div class="info"><div class="title">#${safeRoomName}</div></div>${unreadHtml}`;
		roomList.appendChild(div)
	})
}

// Text shown when the node refuses or ends a room (by WebSocket close code)
function deniedText(code) {
	if (code === 4410) return t('system.room_closed', 'This room was closed by its owner.');
	if (code === 4411) return t('system.room_expired', 'This room has expired. Ask the owner for a new link.');
	if (code === 4429) return t('system.node_busy', 'This node is busy right now. Try again in a few minutes.');
	if (code === 4404) return t('system.room_unknown', 'This tag is not set up on this node. Only the node owner can create rooms — use the link on your tag.');
	if (code === 4405) return t('system.tag_disabled', 'This tag has been switched off by the node owner.');
	if (code === 4406) return t('system.tag_expired', 'This tag link has expired. Ask the owner for a current one.');
	if (code === 4407) return t('system.tag_closed_hours', 'This table is outside opening hours. Please come back during business hours.');
	if (code === 4412) return t('system.tag_link_reset', 'This sticker was reset by the owner. Ask for a new sticker.');
	if (code === 4430) return t('system.node_disabled', 'This node has been switched off by its owner.');
	if (code === 4400) return t('system.room_bad', 'This room link is not valid.');
	return t('system.room_denied', 'This node does not allow that room. Check the room name on your tag.');
}

// Join a room
// 加入一个房间
//   ownerSecret : owner proof from an owner link (optional)
//   fromTap     : true when opened from a tap link — a visitor then does not
//                 create an owner secret of their own
//   tag         : { tagId, dayIndex } when the room comes from a stable tag link
export function joinRoom(userName, roomName, password, modal = null, onResult, ownerSecret = null, fromTap = false, tag = null) {
	const newRd = getNewRoomData();
	newRd.roomName = roomName;
	newRd.myUserName = userName;
	newRd.password = password;
	newRd.tag = tag || null;
	// Owner status is decided by the server, never by the name someone types.
	newRd.isOwner = false;
	newRd.noShare = false;
	newRd.ttlHours = 0;
	newRd.alone = false;
	newRd.mailKey = null;
	newRd.mailAllowed = (password || '').length >= MAILBOX_MIN_PASSWORD;

	// Whoever creates a room from the login form becomes its owner; the secret
	// stays on this device. Opening your own tag again on this device (or an
	// owner link on another one) proves ownership again.
	let secret = isValidOwnerSecret(ownerSecret) ? ownerSecret : getOwnerSecret();
	if (!secret && !fromTap) secret = newOwnerSecret();
	if (secret) saveOwnerSecret(secret);
	newRd.ownerSecret = secret || null;

	roomsData.push(newRd);
	const idx = roomsData.length - 1;
	switchRoom(idx);
	const sidebarUsername = $id('sidebar-username');
	if (sidebarUsername) sidebarUsername.textContent = userName;
	setSidebarAvatar(userName);
	// Room positions shift when another room is closed, so look it up by identity.
	const at = () => roomsData.indexOf(newRd);
	let closed = false;
	const callbacks = {
		onServerClosed: () => {
			failPendingMail(newRd);
			if (onResult && !closed) {
				closed = true;
				onResult(false)
			}
		},		onServerSecured: () => {
			if (modal) modal.remove();
			else {
				const loginContainer = $id('login-container');
				if (loginContainer) loginContainer.style.display = 'none';
				const chatContainer = $id('chat-container');
				if (chatContainer) chatContainer.style.display = '';
				

			}
			if (onResult && !closed) {
				closed = true;
				onResult(true)
			}
			addSystemMsg(t('system.secured', 'Secure connection established'))
			if (/^Guest_/i.test(userName)) {
				addSystemMsg(t('system.name_hint', 'You joined as a guest. Change your name in Settings → Display name.'))
			}
		},
		onOwnerSecret: (secret) => {
			if (!isValidOwnerSecret(secret)) return;
			saveOwnerSecret(secret);
			newRd.ownerSecret = secret;
			addSystemMsg(t('system.owner_secret_saved',
				'Owner key saved on this device. Open Node administration and back it up now.'), true);
		},
		onServerKeyMismatch: (info) => {
			const text = t('system.key_changed',
				'This node is presenting a different security key than before. The connection was refused to protect you. If you are the node owner and just redeployed, open the admin panel to accept the new key.');
			if (at() >= 0) newRd.messages.push({ type: 'system', text });
			if (at() >= 0 && activeRoomIndex === at()) addSystemMsg(text, true);
			window.dispatchEvent(new CustomEvent('nodecrypt:key-mismatch', { detail: info || {} }));
			if (onResult && !closed) { closed = true; onResult(false); }
			if (modal) modal.remove();
			const dropIdx = at();
			if (dropIdx >= 0) roomsData.splice(dropIdx, 1);
		},
		onRoomDenied: (code) => {
			const text = deniedText(code);
			const wasShown = at() >= 0;
			if (wasShown) newRd.messages.push({ type: 'system', text });
			if (wasShown && activeRoomIndex === at()) addSystemMsg(text, true);
			window.dispatchEvent(new CustomEvent('nodecrypt:room-denied', { detail: { room: roomName, code, text } }))
			// The UI was shown optimistically on onServerSecured, before the
			// server validated the room. Roll it back: reset the login button
			// and remove the dead room so the sidebar has no ghost entry.
			// onServerSecured has usually already reported success, so do not
			// check `closed` here: the login button must always be re-enabled.
			if (onResult) {
				closed = true;
				onResult(false)
			}
			if (modal) modal.remove();
			const dropIdx = at();
			if (dropIdx >= 0) roomsData.splice(dropIdx, 1);
			if (roomsData.length) {
				switchRoom(Math.max(0, Math.min(activeRoomIndex, roomsData.length - 1)));
			} else if (!modal) {
				const loginContainer = $id('login-container');
				const chatContainer = $id('chat-container');
				if (loginContainer) loginContainer.style.display = '';
				if (chatContainer) chatContainer.style.display = 'none';
			}
		},
		onClientSecured: (user) => handleClientSecured(at(), user),
		onClientList: (list, selfId, info) => handleClientList(at(), list, selfId, info),
		onClientLeft: (clientId) => handleClientLeft(at(), clientId),
		onClientMessage: (msg) => { markActivity(); handleClientMessage(at(), msg) },
		onMailbox: (items) => receiveOfflineMessages(newRd, items),
		onMailboxReply: (reply) => handleMailboxReply(newRd, reply),
		onMailboxHistory: (reply) => receiveMailboxHistory(newRd, reply)
	};
	// Deriving the room keys takes a moment (PBKDF2); connect once they exist.
	deriveRoomMaterial(roomName, password).then((mat) => {
		if (at() < 0) return;                       // left before the keys were ready
		newRd.mailKey = mat.mailKey;
		const chatInst = new window.NodeCrypt(window.config, callbacks);
		chatInst.setCredentials(userName, roomName, password, {
			rid: mat.rid,
			ownerSecret: secret || '',
			deviceId: getDeviceId(),
			tagId: tag ? tag.tagId : '',
			dayIndex: tag ? tag.dayIndex : null,
			// The link version must reach the server: after "Reset link" it expects
			// the new number, and a client that always said 1 was refused.
			version: tag ? tag.version : 1,
			tagProof: tag ? tag.tagProof : ''
		});
		chatInst.connect();
		newRd.chat = chatInst
	}).catch(() => {
		if (onResult && !closed) {
			closed = true;
			onResult(false)
		}
	});
}

// ---- Offline messages ------------------------------------------------------
const MAIL_MAX_CHARS = 1000;
// How long to wait for the Worker's receipt before telling the sender the note
// was NOT saved. A note is only "left" once the Worker says it stored it.
const MAIL_RECEIPT_TIMEOUT_MS = 12000;
// Reading a long history in slices: how many requests at most, and how long to wait
// between them (the Worker refuses requests closer than 3 seconds apart).
const MAIL_HISTORY_MAX_ROUNDS = 6;
const MAIL_HISTORY_NEXT_DELAY_MS = 3300;

function mailFailText(code) {
	return {
		online: t('system.mail_online', 'Someone just joined — send your message again.'),
		full: t('system.mail_full', 'The owner\'s mailbox is full (20 messages), so this message was not saved. Try again later.'),
		size: t('system.mail_size', 'That message is too long to leave for later.'),
		closed: t('system.tag_link_reset', 'This sticker was reset by the owner. Ask for a new sticker.')
	}[code] || t('system.mail_failed', 'Could not leave the message.');
}

// Called by the composer when nobody else is in the room.
// Returns { ok: false, msg } when it is refused before sending, or
// { ok: true, done } where `done` resolves { ok, msg } once the Worker has
// confirmed (or refused, or timed out). Callers show "saved" only from `done`.
export function leaveOfflineMessage(rd, text) {
	if (!rd || !rd.chat || !rd.mailKey) {
		return { ok: false, msg: t('system.mail_wait', 'Still connecting — try again in a moment.') };
	}
	if (!rd.mailAllowed) {
		// The fix is different for the two audiences: a visitor cannot recreate
		// the room without splitting from the owner into a dead-letter room.
		return rd.isOwner
			? { ok: false, msg: t('system.mail_need_pwd_owner', 'Your room password is too short for encrypted offline messages (8+ characters needed). Recreate the room with a longer password and rewrite your NFC sticker — nothing needs to be deleted.') }
			: rd.alone
				? { ok: false, msg: t('system.mail_need_pwd_alone', 'This room\'s password is too short for encrypted offline messages, and nobody else is here right now — your message cannot be delivered. Ask the room owner to recreate the room with an 8+ character password and rewrite the NFC sticker.') }
				: { ok: false, msg: t('system.mail_need_pwd', 'This room\'s password is too short for encrypted offline messages. Type your message here so the people in this room can see it; the room owner needs to recreate the room with an 8+ character password to receive offline messages.') };
	}
	if (text.length > MAIL_MAX_CHARS) {
		return { ok: false, msg: t('system.mail_long', 'A message left for later can be up to 1000 characters.') };
	}
	const requestId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
	if (!rd.mailPending) rd.mailPending = new Map();
	const done = new Promise((resolve) => {
		const finish = (result) => {
			const p = rd.mailPending.get(requestId);
			if (!p) return;
			rd.mailPending.delete(requestId);
			clearTimeout(p.timer);
			resolve(result);
		};
		const timer = setTimeout(() => finish({ ok: false, msg: t('system.mail_timeout', 'No confirmation from the server, so the message was NOT saved. Try again.') }), MAIL_RECEIPT_TIMEOUT_MS);
		if (timer && typeof timer.unref === 'function') timer.unref();
		rd.mailPending.set(requestId, { finish, timer });
		sealMail(rd.mailKey, { n: rd.myUserName, t: text, ts: Date.now() })
			.then((blob) => {
				if (!rd.chat || rd.chat.putMailbox(blob, requestId) === false) finish({ ok: false, msg: t('system.mail_failed', 'Could not leave the message.') });
			})
			.catch(() => finish({ ok: false, msg: t('system.mail_failed', 'Could not leave the message.') }));
	});
	return { ok: true, done };
}

// ---- Doorbell: a live message and the owner dropping offline ----------------
// A visitor of a doorbell tag asks the Worker for a receipt on each live text.
// "delivered" -> nothing more to do. "absent" -> the owner was gone by the time
// it arrived, so this browser seals the same text as a note (only it can: a live
// message is encrypted with a key that dies with the connection).
export function trackDoorbellText(rd, requestId, text) {
	if (!rd.msgPending) rd.msgPending = new Map();
	const timer = setTimeout(() => rd.msgPending.delete(requestId), 20000);
	if (timer && typeof timer.unref === 'function') timer.unref();
	rd.msgPending.set(requestId, { text, timer });
}

function handleDoorbellReceipt(rd, reply) {
	const p = rd.msgPending && rd.msgPending.get(reply.r);
	if (!p) return;
	rd.msgPending.delete(reply.r);
	clearTimeout(p.timer);
	if (reply.ok === true) return;
	const left = leaveOfflineMessage(rd, p.text);
	if (!left.ok) { roomNote(rd, left.msg); return; }
	roomNote(rd, t('system.doorbell_rerouted', 'The owner just went offline, so your message was left as a note for them.'));
	left.done.then((res) => { if (!res.ok) roomNote(rd, res.msg); });
}

// Doorbell room, owner side. With exactly one visitor the reply goes to them
// without a choice; with two or more there is no default and nothing is sent
// until the owner picks one. The target is the connection id the Worker gave
// that visitor, never a nickname.
export function syncDoorbellTarget(rd) {
	if (!rd || !rd.isOwner || rd.policy !== 'doorbell') return;
	const visitors = (rd.userList || []).filter((u) => u.clientId !== rd.myId);
	// 1. A target who is no longer here is dropped first, so the rules below
	//    start from what is really in the room.
	if (rd.privateChatTargetId && !visitors.some((u) => u.clientId === rd.privateChatTargetId)) {
		rd.privateChatTargetId = null;
		rd.privateChatTargetName = null;
		rd.targetAuto = false;
	}
	// 2. Exactly one visitor: answer them without asking. Two or more: withdraw
	//    an automatic choice (a choice the owner made stays).
	if (visitors.length === 1) {
		if (!rd.privateChatTargetId) {
			rd.privateChatTargetId = visitors[0].clientId;
			rd.privateChatTargetName = visitors[0].username || visitors[0].userName || '';
			rd.targetAuto = true;
		}
	} else if (rd.targetAuto) {
		rd.privateChatTargetId = null;
		rd.privateChatTargetName = null;
		rd.targetAuto = false;
	}
}

// True when the owner of a doorbell room has visitors but has not chosen whom
// to answer: a public send is refused, never turned into a broadcast.
export function doorbellNeedsTarget(rd) {
	if (!rd || !rd.isOwner || rd.policy !== 'doorbell' || rd.privateChatTargetId) return false;
	return (rd.userList || []).some((u) => u.clientId !== rd.myId);
}

// The Worker's answer to a note we left ('put') or a delete the owner asked for
// ('del'). A put receipt is matched by request id: another request's reply is
// never taken as this note's confirmation.
export function handleMailboxReply(rd, reply) {
	if (!rd || !reply || typeof reply.r !== 'string') return;
	if (reply.k === 'msg') return handleDoorbellReceipt(rd, reply);
	if (reply.k === 'del') {
		const p = rd.mailDelPending && rd.mailDelPending.get(reply.r);
		if (!p) return;
		rd.mailDelPending.delete(reply.r);
		p.finish(reply.ok === true);
		return;
	}
	const p = rd.mailPending && rd.mailPending.get(reply.r);
	if (!p) return;                       // not ours, or already timed out
	if (reply.ok === true) p.finish({ ok: true });
	else p.finish({ ok: false, msg: mailFailText(reply.e) });
}

// The connection closed: nothing more will arrive, so every note still waiting
// for a receipt is reported as not saved instead of waiting for the timer.
export function failPendingMail(rd) {
	if (!rd || !rd.mailPending) return;
	for (const p of [...rd.mailPending.values()]) p.finish({ ok: false, msg: t('system.mail_timeout', 'No confirmation from the server, so the message was NOT saved. Try again.') });
}

// Ask the Worker to delete notes. Only the node owner is allowed; the screen
// removes them only after the Worker confirms.
function deleteOfflineMessages(rd, ids, onDone, day, ver) {
	if (!rd || !rd.chat || !ids.length) return onDone(false);
	if (!rd.mailDelPending) rd.mailDelPending = new Map();
	const requestId = 'd' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
	const timer = setTimeout(() => {
		const p = rd.mailDelPending.get(requestId);
		if (p) { rd.mailDelPending.delete(requestId); onDone(false); }
	}, MAIL_RECEIPT_TIMEOUT_MS);
	if (timer && typeof timer.unref === 'function') timer.unref();
	rd.mailDelPending.set(requestId, { finish: (ok) => { clearTimeout(timer); onDone(ok); } });
	if (rd.chat.deleteMailbox(ids, requestId, day, ver) === false) {
		rd.mailDelPending.delete(requestId);
		clearTimeout(timer);
		onDone(false);
	}
}

// Messages that were left for us while we were away. Reading does not delete
// them: they stay on the server until the owner deletes them or they expire, so
// a refresh or a second device still sees them. A note that cannot be decrypted
// is kept, never confirmed away.
export async function receiveOfflineMessages(rd, items) {
	if (!rd || !rd.mailKey || !Array.isArray(items)) return;
	const { shown, unreadable } = await openNotes(rd, rd.mailKey, items);
	const idx = roomsData.indexOf(rd);
	if (shown.length) {
		const intro = t('system.mail_intro', 'Left for you while you were away (kept on the server until you delete them or they expire):');
		showNotes(rd, intro, shown, undefined);
		if (window.notifyMessage) window.notifyMessage(rd.roomName, 'text', t('system.mail_notify', 'You have messages from while you were away'));
	}
	if (unreadable && idx === activeRoomIndex) addSystemMsg(t('system.mail_unreadable', 'Some messages left for you could not be read. They stay on the server until they expire.'), true);
}

// Decrypt a list of stored notes with one key. Notes already shown are skipped;
// a note that cannot be read is only counted, never touched.
async function openNotes(rd, key, items) {
	if (!rd.mailSeen) rd.mailSeen = new Set();
	const shown = [];
	let unreadable = 0;
	for (const it of items) {
		if (!it || typeof it.i !== 'string' || rd.mailSeen.has(it.i)) continue;
		try {
			const m = await openMail(key, it.m);
			if (m && typeof m.t === 'string' && typeof m.n === 'string') {
				rd.mailSeen.add(it.i);
				shown.push({ id: it.i, n: m.n.slice(0, 15), t: m.t.slice(0, MAIL_MAX_CHARS), ts: Number(m.ts) || Number(it.t) || Date.now() });
			} else unreadable++;
		} catch (e) { unreadable++; }
	}
	return { shown, unreadable };
}

// Put notes on screen (and in the room's message list). `day` is set for notes
// from an earlier period so their delete request names that period.
function showNotes(rd, intro, shown, day, ver) {
	const idx = roomsData.indexOf(rd);
	rd.messages.push({ type: 'system', text: intro, timestamp: Date.now() });
	if (idx === activeRoomIndex) addSystemMsg(intro, true);
	for (const m of shown) {
		let label = m.n + t('ui.offline_tag', ' (offline)');
		if (day !== undefined || ver !== undefined) {
			try { label += ' · ' + new Date(m.ts).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }); } catch (e) { /* keep the plain label */ }
		}
		rd.messages.push({ type: 'other', text: m.t, userName: label, avatar: m.n, msgType: 'text', timestamp: m.ts, mailId: m.id, mailDay: day, mailVer: ver });
		if (idx === activeRoomIndex) {
			addOtherMsg(m.t, label, m.n, true, 'text', m.ts);
			attachDeleteButton(rd, m.id, day, ver);
		}
	}
}

// ---- Earlier periods (owner only) -------------------------------------------
// A rotating tag gets a new room every period, so a note left yesterday sits
// under yesterday's room and is not delivered when the owner opens today's.
// The Worker lists those notes (ciphertext) for the owner; this browser derives
// each period's key from the tag key and reads them.
export function requestMailboxHistory(rd) {
	if (!rd || !rd.chat || !rd.isOwner || !rd.tag || !rd.tag.tagKey || rd.historyRequested) return false;
	// A fixed tag has no earlier periods, but a reset leaves notes under its old link
	// versions; the Worker answers with whichever of the two exist (possibly nothing).
	rd.historyRequested = true;
	return rd.chat.requestMailboxHistory('h' + Date.now()) !== false;
}

export async function receiveMailboxHistory(rd, reply) {
	if (!rd || !reply || !rd.tag || !rd.tag.tagKey) return;
	if (reply.ok !== true) {
		if (reply.e === 'error') roomNote(rd, t('system.mail_history_failed', 'Earlier messages could not be loaded right now.'));
		return;
	}
	if (!Array.isArray(reply.p)) return;
	const current = Number(rd.tag.version) || 1;
	// A long list is read in slices. A note seen in an earlier slice (the list can shift
	// by one period between slices) is not drawn twice: openNotes skips ids in rd.mailSeen.
	const groups = reply.p
		.filter((g) => g && (g.d === null || g.d === undefined || Number.isInteger(g.d)) && Array.isArray(g.n))
		.map((g) => ({ d: Number.isInteger(g.d) ? g.d : null, v: Number.isInteger(g.v) ? g.v : current, n: g.n }))
		// Older link versions first, then by period.
		.sort((a, b) => (a.v - b.v) || ((a.d === null ? -1 : a.d) - (b.d === null ? -1 : b.d)));
	let unreadable = 0;
	for (const g of groups) {
		let key;
		try {
			// The link in the address bar carries the key of ITS version only. An earlier
			// version's key is derived from the master seed, which this device may not
			// have (an owner link carries none): then those notes stay unread, not lost.
			let tagKey = rd.tag.tagKey;
			if (g.v !== current) {
				if (!hasMasterSeed()) { unreadable += g.n.length; continue; }
				tagKey = await deriveTagKey(getMasterSeed(), rd.tag.tagId, g.v);
			}
			const { roomName, password } = await deriveTagRoom(rd.tag.tagId, tagKey, g.d, g.v);
			key = (await deriveRoomMaterial(roomName, password)).mailKey;
		} catch (e) { unreadable += g.n.length; continue; }
		const res = await openNotes(rd, key, g.n);
		unreadable += res.unreadable;
		if (res.shown.length) {
			const intro = g.v === current
				? t('system.mail_history_intro', 'Left for you earlier (kept on the server until you delete them or they expire):')
				: t('system.mail_history_old_intro', 'Left for you under an earlier link of this sticker (kept on the server until you delete them or they expire):');
			showNotes(rd, intro, res.shown, g.d, g.v === current ? undefined : g.v);
		}
	}
	rd.historyUnreadable = (rd.historyUnreadable || 0) + unreadable;
	// More of the list to read: ask again, a little later (the Worker spaces these
	// requests out). Give up after a few rounds and say so.
	rd.historyRounds = (rd.historyRounds || 0) + 1;
	let partial = reply.w === 'periods';
	if (Number.isInteger(reply.next) && reply.next > 0 && reply.w !== 'items') {
		if (rd.historyRounds < MAIL_HISTORY_MAX_ROUNDS && rd.chat) {
			setTimeout(() => { if (rd.chat) rd.chat.requestMailboxHistory('h' + Date.now(), reply.next); }, MAIL_HISTORY_NEXT_DELAY_MS);
			return;
		}
		partial = true;
	}
	if (reply.w === 'items') roomNote(rd, t('system.mail_history_more', 'There are more earlier messages than can be shown at once. Delete some to see the rest.'));
	else if (reply.more && reply.w === undefined) roomNote(rd, t('system.mail_history_more', 'There are more earlier messages than can be shown at once. Delete some to see the rest.'));
	if (partial) roomNote(rd, t('system.mail_history_partial', 'Some earlier messages may not have been checked: this tag has been reset or changed many times. They stay on the server until they expire.'));
	if (rd.historyUnreadable) roomNote(rd, t('system.mail_unreadable', 'Some messages left for you could not be read. They stay on the server until they expire.'));
	rd.historyUnreadable = 0;
}

// A small "Delete" under the note just drawn. The bubble goes only after the
// Worker confirms; a failure leaves it in place with a message.
function attachDeleteButton(rd, mailId, day, ver) {
	const wraps = document.querySelectorAll('#chat-area .bubble-other-wrap');
	const wrap = wraps[wraps.length - 1];
	const meta = wrap && wrap.querySelector('.bubble-meta');
	if (!meta) return;
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = 'mail-del';
	btn.textContent = t('ui.mail_delete', 'Delete');
	btn.addEventListener('click', () => {
		btn.disabled = true;
		deleteOfflineMessages(rd, [mailId], (ok) => {
			if (ok) {
				rd.messages = rd.messages.filter((m) => m.mailId !== mailId);
				if (wrap.isConnected) wrap.remove();
			} else {
				btn.disabled = false;
				if (roomsData[activeRoomIndex] === rd) addSystemMsg(t('system.mail_failed', 'Could not leave the message.'));
			}
		}, day, ver);
	});
	meta.appendChild(document.createTextNode(' · '));
	meta.appendChild(btn);
}

// Idle-exit bookkeeping: any activity resets the clock.
function markActivity() {
	if (typeof window.__ncActivity === 'function') window.__ncActivity();
}

// Change the display name of the active room and broadcast it to all peers.
// 修改当前房间的昵称并广播给房间里所有人。
export function renameActive(newName) {
	const rd = roomsData[activeRoomIndex];
	if (!rd || !rd.chat || typeof rd.chat.rename !== 'function') return false;
	const name = String(newName || '').trim().slice(0, 15);
	if (!name || name === rd.myUserName) return false;
	if (!rd.chat.rename(name)) return false;
	rd.myUserName = name;
	saveName(name);
	if (rd.myId && rd.userMap && rd.userMap[rd.myId]) {
		rd.userMap[rd.myId].userName = name;
	}
	const selfIdx = (rd.userList || []).findIndex(u => u.clientId === rd.myId);
	if (selfIdx >= 0) rd.userList[selfIdx].userName = name;
	const sidebarUsername = $id('sidebar-username');
	if (sidebarUsername) sidebarUsername.textContent = name;
	setSidebarAvatar(name);
	renderMainHeader();
	renderUserList(false);
	addSystemMsg(t('system.name_changed', 'You are now known as {name}.').replace('{name}', name));
	return true;
}

// Settings panel reaches the rename function through this global to avoid a
// circular import between ui.js, room.js and util.settings.js.
if (typeof window !== 'undefined') window.__ncRenameSelf = renameActive;

// Handle the client list update
// 处理客户端列表更新
// Add a system note to a room, shown right away if that room is on screen.
function roomNote(rd, text) {
	rd.messages.push({ type: 'system', text, timestamp: Date.now() });
	if (roomsData[activeRoomIndex] === rd) addSystemMsg(text, true);
}

export function handleClientList(idx, list, selfId, info) {
	const rd = roomsData[idx];
	if (!rd) return;
	if (info) {
		rd.isOwner = !!info.owner;
		// The server has now said whether this connection is the owner (see syncOwnerEntry).
		rd.ownerChecked = true;
		rd.noShare = !!info.noShare;
		rd.ttlHours = info.ttlHours || 0;
		rd.tagInfo = info.tag || null;
		rd.policy = info.tag && info.tag.policy === 'doorbell' ? 'doorbell' : 'shared';
		if (rd.isOwner && !rd.ownerHintShown) {
			rd.ownerHintShown = true;
			roomNote(rd, info.claimed
				? t('system.node_claimed', "You are now the owner of this node. Only you can create rooms here — strangers who find the address cannot. Open Settings → NFC Tap Link to copy your tag link, and save your Owner link somewhere safe.")
				: t('system.room_ready', 'Room ready — open Settings → NFC Tap Link to copy your tag link.'));
		}
	}
	if (rd.isOwner) requestMailboxHistory(rd);
	if (!rd.isOwner && rd.policy === 'doorbell' && !rd.doorbellNoted) {
		rd.doorbellNoted = true;
		roomNote(rd, t('system.doorbell_note', 'What you write here can only be seen by the owner of this sticker.'));
	}
	rd.alone = list.length === 0;
	if (rd.alone && !rd.aloneHinted) {
		// Wait a moment: people already in the room appear in the list a beat after we join.
		rd.aloneHinted = true;
		setTimeout(() => {
			if (!rd.alone || roomsData.indexOf(rd) < 0) { rd.aloneHinted = false; return; }
			// The owner is not a visitor: "messages wait for the owner" would be addressed to himself.
			if (rd.isOwner) { roomNote(rd, t('system.owner_alone', 'Nobody else is here right now. When a visitor leaves you a note, it shows up here.')); return; }
			roomNote(rd, rd.mailAllowed
				? t('system.alone_mail', "You're the only one here. Messages you send now are left for the owner — encrypted, kept up to 7 days or until the owner deletes them.")
				: t('system.alone_live', "You're the only one here. Messages only reach people who are in the room at the same time."));
		}, 2500);
	}
	const oldUserIds = new Set((rd.userList || []).map(u => u.clientId));
	const newUserIds = new Set(list.map(u => u.clientId));
	for (const oldId of oldUserIds) {
		// The server's list never contains selfId; ours does. Without this
		// exclusion every list refresh prints "<me> left the conversation".
		if (oldId !== selfId && !newUserIds.has(oldId)) {
			handleClientLeft(idx, oldId)
		}
	}
	// The server's member list contains peers only (`p: live.filter(... !== member)`),
	// so add ourselves explicitly. Otherwise the "online members" panel never shows
	// "me", even though the header counter compensated for the missing entry.
	rd.userList = list.slice();
	if (selfId && !rd.userList.some(u => u.clientId === selfId)) {
		rd.userList.push({ clientId: selfId, username: rd.myUserName || t('ui.anonymous', 'Anonymous') });
	}
	rd.userMap = {};
	rd.userList.forEach(u => {
		rd.userMap[u.clientId] = u
	});
	rd.myId = selfId;
	syncDoorbellTarget(rd);
	if (activeRoomIndex === idx) {
		renderUserList(false);
		renderMainHeader();
		updateChatInputStyle()
	}
	rd.initCount = (rd.initCount || 0) + 1;
	if (rd.initCount === 2) {
		rd.isInitialized = true;
		rd.knownUserIds = new Set(list.map(u => u.clientId))
	}
}

// Handle client secured event
// 处理客户端安全连接事件
export function handleClientSecured(idx, user) {
	const rd = roomsData[idx];
	if (!rd) return;
	// The server's client list has peers only, so we append ourselves locally.
	// Never treat our own secured/rename event as a peer joining or as presence
	// of another person: that would emit "<me> joined the conversation" and
	// clear rd.alone in an empty room.
	const isSelf = !!rd.myId && user.clientId === rd.myId;
	if (!isSelf) rd.alone = false;
	rd.userMap[user.clientId] = user;
	const existingUserIndex = rd.userList.findIndex(u => u.clientId === user.clientId);
	if (existingUserIndex === -1) {
		rd.userList.push(user)
	} else {
		rd.userList[existingUserIndex] = user
	}
	syncDoorbellTarget(rd);        // a visitor finishing the handshake changes who is "the only one"
	if (activeRoomIndex === idx) {
		renderUserList(false);
		renderMainHeader();
		updateChatInputStyle()
	}
	if (!rd.isInitialized || isSelf) {
		return
	}
	const isNew = !rd.knownUserIds.has(user.clientId);
	if (isNew) {
		rd.knownUserIds.add(user.clientId);		const name = user.userName || user.username || user.name || t('ui.anonymous', 'Anonymous');
		const msg = `${name} ${t('system.joined', 'joined the conversation')}`;
		rd.messages.push({
			type: 'system',
			text: msg
		});
		if (activeRoomIndex === idx) addSystemMsg(msg, true);
		if (window.notifyMessage) {
			window.notifyMessage(rd.roomName, 'system', msg)
		}
	}
}

// Handle client left event
// 处理客户端离开事件
export function handleClientLeft(idx, clientId) {
	const rd = roomsData[idx];
	if (!rd || clientId === rd.myId) return;
	if (rd.privateChatTargetId === clientId) {
		rd.privateChatTargetId = null;
		rd.privateChatTargetName = null;
		if (activeRoomIndex === idx) {
			updateChatInputStyle()
		}
	}
	const user = rd.userMap[clientId];
	const name = user ? (user.userName || user.username || user.name || 'Anonymous') : 'Anonymous';
	const msg = `${name} ${t('system.left', 'left the conversation')}`;
	rd.messages.push({
		type: 'system',
		text: msg
	});
	if (activeRoomIndex === idx) addSystemMsg(msg, true);
	rd.userList = rd.userList.filter(u => u.clientId !== clientId);
	syncDoorbellTarget(rd);
	delete rd.userMap[clientId];
	// userList now includes ourselves, so an empty room still has one entry.
	// Only peers count for "alone": otherwise leaving a message after the last
	// peer leaves would silently fall through to live send into an empty room.
	rd.alone = !(rd.userList || []).some(u => u.clientId !== rd.myId);
	if (activeRoomIndex === idx) {
		renderUserList(false);
		renderMainHeader();
		updateChatInputStyle()
	}
}

// Handle client message event
// 处理客户端消息事件
export function handleClientMessage(idx, msg) {
	const newRd = roomsData[idx];
	if (!newRd) return;

	// Prevent processing own messages unless it's a private message sent to oneself
	if (msg.clientId === newRd.myId && msg.userName === newRd.myUserName && !msg.type.includes('_private')) {
		return;
	}

	let msgType = msg.type || 'text';

	// Handle file messages
	if (msgType.startsWith('file_')) {
		// Part 1: Update message history and send notifications (for 'file_start' type)
		if (msgType === 'file_start' || msgType === 'file_start_private') {
			let realUserName = msg.userName;
			if (!realUserName && msg.clientId && newRd.userMap[msg.clientId]) {
				realUserName = newRd.userMap[msg.clientId].userName || newRd.userMap[msg.clientId].username || newRd.userMap[msg.clientId].name;
			}
			const historyMsgType = msgType === 'file_start_private' ? 'file_private' : 'file';
			
			const fileId = msg.data && msg.data.fileId;
			if (fileId) { // Only proceed if we have a fileId
				const messageAlreadyInHistory = newRd.messages.some(
					m => m.msgType === historyMsgType && m.text && m.text.fileId === fileId && m.userName === realUserName
				);

				if (!messageAlreadyInHistory) {
					newRd.messages.push({
						type: 'other',
						text: msg.data, // This is the file metadata object
						userName: realUserName,
						avatar: realUserName,
						msgType: historyMsgType,
						timestamp: (msg.data && msg.data.timestamp) || Date.now() 
					});
				}
			}

			const notificationMsgType = msgType.includes('_private') ? 'private file' : 'file';
			if (window.notifyMessage && msg.data && msg.data.fileName) {
				window.notifyMessage(newRd.roomName, notificationMsgType, `${msg.data.fileName}`, realUserName);
			}
		}

		// Part 2: Collect the file data, and draw it only when this room is on screen.
		// Volumes that arrive for a room the person is not looking at must still be
		// stored, or the file would never complete in that room.
		const roomOnScreen = activeRoomIndex === idx;
		if (window.handleFileMessage) {
			window.handleFileMessage(msg.data, msgType.includes('_private'), roomOnScreen);
		}
		if (!roomOnScreen && (msgType === 'file_start' || msgType === 'file_start_private')) {
			newRd.unreadCount = (newRd.unreadCount || 0) + 1;
			renderRooms(activeRoomIndex);
		}
		return; // File messages are fully handled.
	}

	// Handle image messages (both new and legacy formats)
	if (msgType === 'image' || msgType === 'image_private') {
		// Already has correct type
	} else if (!msgType.includes('_private')) {
		// Handle legacy image detection
		if (msg.data && typeof msg.data === 'string' && msg.data.startsWith('data:image/')) {
			msgType = 'image';
		} else if (msg.data && typeof msg.data === 'object' && msg.data.image) {
			msgType = 'image';
		}
	}
	let realUserName = msg.userName;
	if (!realUserName && msg.clientId && newRd.userMap[msg.clientId]) {
		realUserName = newRd.userMap[msg.clientId].userName || newRd.userMap[msg.clientId].username || newRd.userMap[msg.clientId].name;
	}

	// Add message to messages array for chat history
	roomsData[idx].messages.push({
		type: 'other',
		text: msg.data,
		userName: realUserName,
		avatar: realUserName,
		msgType: msgType,
		timestamp: Date.now()
	});

	// Only add message to chat display if it's for the active room
	if (activeRoomIndex === idx) {
		if (window.addOtherMsg) {
			window.addOtherMsg(msg.data, realUserName, realUserName, false, msgType);
		}
	} else {
		roomsData[idx].unreadCount = (roomsData[idx].unreadCount || 0) + 1;
		renderRooms(activeRoomIndex);
	}

	const notificationMsgType = msgType.includes('_private') ? `private ${msgType.split('_')[0]}` : msgType;
	if (window.notifyMessage) {
		window.notifyMessage(newRd.roomName, notificationMsgType, msg.data, realUserName);
	}
}

// Toggle private chat with a user
// 切换与某用户的私聊
export function togglePrivateChat(targetId, targetName) {
	const rd = roomsData[activeRoomIndex];
	if (!rd) return;
	rd.targetAuto = false;                 // a choice the owner made is never undone by the list
	if (rd.privateChatTargetId === targetId) {
		rd.privateChatTargetId = null;
		rd.privateChatTargetName = null
	} else {
		rd.privateChatTargetId = targetId;
		rd.privateChatTargetName = targetName
	}
	renderUserList();
	updateChatInputStyle()
}


// Exit the current room
// 退出当前房间
export function exitRoom() {
	if (activeRoomIndex >= 0 && roomsData[activeRoomIndex]) {
		const chatInst = roomsData[activeRoomIndex].chat;
		if (chatInst && typeof chatInst.destruct === 'function') {
			chatInst.destruct()
		} else if (chatInst && typeof chatInst.disconnect === 'function') {
			chatInst.disconnect()
		}
		roomsData[activeRoomIndex].chat = null;
		roomsData.splice(activeRoomIndex, 1);
		if (roomsData.length > 0) {
			switchRoom(0);
			return true
		} else {
			return false
		}
	}
	return false
}

// Join a room derived from a stable tag link. The room name and password are
// computed locally from the tag key and the server's day index, so the tag
// itself never has to be rewritten when the room rotates.
export async function joinTagRoom(userName, tagId, tagKey, dayIndex, onResult, ownerSecret = null, version = 1) {
	try {
		const { roomName, password } = await deriveTagRoom(tagId, tagKey, dayIndex, version);
		const tagProof = await deriveTagProof(tagKey, tagId, version);
		// The tag key stays in memory on this device only. It is never sent to
		// the server, but it lets the settings panel show the stable tag link
		// again, so the buyer can copy it without rewriting the tag.
		joinRoom(userName, roomName, password, null, onResult, ownerSecret, true, { tagId, dayIndex, tagKey, version, tagProof });
		return true;
	} catch (e) {
		if (onResult) onResult(false);
		return false;
	}
}

export { roomsData, activeRoomIndex };

// Listen for sidebar username update event
// 监听侧边栏用户名更新事件
window.addEventListener('updateSidebarUsername', () => {
	if (activeRoomIndex >= 0 && roomsData[activeRoomIndex]) {
		const rd = roomsData[activeRoomIndex];
		const sidebarUsername = document.getElementById('sidebar-username');
		if (sidebarUsername && rd.myUserName) {
			sidebarUsername.textContent = rd.myUserName;
		}
		// Also update the avatar to ensure consistency
		if (rd.myUserName) {
			setSidebarAvatar(rd.myUserName);
		}
	}
});