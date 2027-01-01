// NodeCrypt core cryptographic client for secure chat
// NodeCrypt 安全聊天的核心加密客户端

import {
	sha256
} from 'js-sha256';
import {
	ec as elliptic
} from 'elliptic';
import {
	Buffer
} from 'buffer';
import { seal, open, toB64, fromB64 } from './util.aead.js';
window.Buffer = Buffer;

// Main NodeCrypt class for secure communication
// 用于安全通信的 NodeCrypt 主类
class NodeCrypt {
	// Initialize NodeCrypt instance
	// 初始化 NodeCrypt 实例
	constructor(config = {}, callbacks = {}) {
		this.config = {
			rsaPublic: config.rsaPublic || '',
			wsAddress: config.wsAddress || '',
			reconnectDelay: config.reconnectDelay || 3000,
			pingInterval: config.pingInterval || 20000,
			debug: config.debug || false,
			// Optional build-time pin (see brand.json / admin panel).
			pinnedServerKeyFingerprint: config.pinnedServerKeyFingerprint || '',
		};
		this.serverKeyFingerprint = null;
		this.serverKeyMismatch = null;
		this.callbacks = {
			onServerClosed: callbacks.onServerClosed || null,
			onServerSecured: callbacks.onServerSecured || null,
			onClientSecured: callbacks.onClientSecured || null,
			onClientList: callbacks.onClientList || null,
			onClientMessage: callbacks.onClientMessage || null,
			onRoomDenied: callbacks.onRoomDenied || null,
			onServerKeyMismatch: callbacks.onServerKeyMismatch || null,
			onOwnerSecret: callbacks.onOwnerSecret || null,
			onMailbox: callbacks.onMailbox || null,
			onMailboxReply: callbacks.onMailboxReply || null,
			onMailboxHistory: callbacks.onMailboxHistory || null,
		};
		this.SERVER_KEY_STORAGE = 'nodecrypt_server_key_fp';
		try {
			this.clientEc = new elliptic('curve25519')
		} catch (error) {
			this.logEvent('constructor', error, 'error')
		}
		this.serverKeys = null;
		this.serverShared = null;
		this.credentials = null;
		this.connection = null;
		this.reconnect = null;
		this.ping = null;
		this.channel = {};
		this.setCredentials = this.setCredentials.bind(this);
		this.rename = this.rename.bind(this);
		this.connect = this.connect.bind(this);
		this.destruct = this.destruct.bind(this);
		this.onOpen = this.onOpen.bind(this);
		this.onMessage = this.onMessage.bind(this);
		this.onError = this.onError.bind(this);
		this.onClose = this.onClose.bind(this);
		this.logEvent = this.logEvent.bind(this);
		this.isOpen = this.isOpen.bind(this);
		this.isClosed = this.isClosed.bind(this);
		this.startReconnect = this.startReconnect.bind(this);
		this.stopReconnect = this.stopReconnect.bind(this);
		this.startPing = this.startPing.bind(this);
		this.stopPing = this.stopPing.bind(this);
		this.disconnect = this.disconnect.bind(this);
		this.sendMessage = this.sendMessage.bind(this);
		this.sendChannelMessage = this.sendChannelMessage.bind(this);
		this.encryptServerMessage = this.encryptServerMessage.bind(this);
		this.decryptServerMessage = this.decryptServerMessage.bind(this);
		this.encryptClientMessage = this.encryptClientMessage.bind(this);
		this.decryptClientMessage = this.decryptClientMessage.bind(this)
	}

	// Set user credentials (username, channel, password)
	// 设置用户凭证（用户名、频道、密码）
	setCredentials(username, channel, password, extra = {}) {
		this.logEvent('setCredentials');
		try {
			this.credentials = {
				username: username,
				channel: sha256(channel),
				password: sha256(password),
				rid: extra.rid || '',
				ownerSecret: extra.ownerSecret || '',
				deviceId: extra.deviceId || '',
				// Stable-tag mode: the tag id is public and lets the server check
				// the tag registry; the tag key never leaves the browser.
				tagId: extra.tagId || '',
				dayIndex: (extra.dayIndex === undefined || extra.dayIndex === null) ? null : Number(extra.dayIndex),
				// Sent to the server so a reset sticker can be refused even by a
				// modified client that ignores the link-version check.
				tagVersion: Math.max(1, Math.min(9999, Number(extra.version) || 1)),
				tagProof: extra.tagProof || ''
			}
		} catch (error) {
			this.logEvent('setCredentials', error, 'error');
			return (false)
		}
		return (true)
	}

	// Change the display name without leaving the room. Reuses the encrypted
	// "u" packet sent on join, so peers see the new name immediately.
	// 不离开房间修改昵称：复用进房时的加密 u 包，其他人立即看到新名字。
	rename(username) {
		this.logEvent('rename');
		if (typeof username !== 'string') return false;
		const name = username.trim().slice(0, 15);
		if (!name || !this.credentials) return false;
		this.credentials.username = name;
		for (const clientId in this.channel) {
			const ch = this.channel[clientId];
			if (!ch || !ch.shared) continue;
			try {
				this.sendMessage(this.encryptServerMessage({
					a: 'c',
					p: this.encryptClientMessage({ a: 'u', p: name }, ch.shared),
					c: clientId
				}, this.serverShared));
			} catch (error) {
				this.logEvent('rename', error, 'error');
			}
		}
		return true;
	}

	// Connect to the server
	// 连接到服务器
	connect() {
		if (!this.credentials) {
			return (false)
		}
		this.logEvent('connect', this.config.wsAddress);
		this.stopReconnect();
		this.stopPing();
		this.serverKeys = null;
		this.serverShared = null;
		this.channel = {};
		try {
			this.connection = new WebSocket(this.config.wsAddress);
			this.connection.onopen = this.onOpen;
			this.connection.onmessage = this.onMessage;
			this.connection.onerror = this.onError;
			this.connection.onclose = this.onClose
		} catch (error) {
			this.logEvent('connect', error, 'error');
			return (false)
		}
		return (true)
	}

	// Clean up and disconnect
	// 清理并断开连接
	destruct() {
		this.logEvent('destruct');
		this.stopReconnect();
		this.stopPing();
		this.reconnect = null;
		this.ping = null;
		this.config = {
			rsaPublic: '',
			wsAddress: '',
			reconnectDelay: 3000,
			pingInterval: 15000,
			debug: false,
		};
		this.callbacks.onServerClosed = null;
		this.callbacks.onServerSecured = null;
		this.callbacks.onClientSecured = null;
		this.callbacks.onClientList = null;
		this.callbacks.onClientMessage = null;
		this.callbacks.onRoomDenied = null;
		this.callbacks.onServerKeyMismatch = null;
		this.callbacks.onMailbox = null;
		this.callbacks.onMailboxReply = null;
		this.callbacks.onMailboxHistory = null;
		this.clientEc = null;
		this.serverKeys = null;
		this.serverShared = null;
		this.credentials = null;
		this.connection.onopen = null;
		this.connection.onmessage = null;
		this.connection.onerror = null;
		this.connection.onclose = null;
		try {
			this.connection.removeAllListeners()
		} catch (error) {
			this.logEvent('destruct', error, 'error')
		}
		try {
			this.connection.close()
		} catch (error) {
			this.logEvent('destruct', error, 'error')
		}
		this.connection = null;
		this.channel = {};
		return (true)
	}

	// WebSocket open event handler
	// WebSocket 连接打开事件处理
	async onOpen() {
		this.logEvent('onOpen');
		this.startPing();
		try {
			this.serverKeys = await crypto.subtle.generateKey({
				name: 'ECDH',
				namedCurve: 'P-384'
			}, false, ['deriveKey', 'deriveBits']);
			this.serverShared = null;
			this.sendMessage(Buffer.from(await crypto.subtle.exportKey('raw', this.serverKeys.publicKey)).toString('hex'))
		} catch (error) {
			this.logEvent('onOpen', error, 'error')
		}
	}

	// WebSocket message event handler
	// WebSocket 消息事件处理
	async onMessage(event) {
		if (!event || !this.isString(event.data)) {
			return
		}
		if (event.data === 'pong') {
			return
		}
		this.logEvent('onMessage', event.data);
		try {
			const data = JSON.parse(event.data);
			if (data.type === 'server-key') {
				const result = await this.handleServerKey(data.key);
				if (!result) {
					// A refused key must not be retried in a loop: stop here and
					// let the UI explain what happened.
					this.credentials = null;
					this.stopReconnect();
					this.disconnect();
					if (this.callbacks.onServerKeyMismatch && this.serverKeyMismatch) {
						try {
							this.callbacks.onServerKeyMismatch(this.serverKeyMismatch)
						} catch (error) {
							this.logEvent('onMessage-key-mismatch-callback', error, 'error')
						}
					}
					return
				}
			}
		} catch (e) {}
		if (!this.serverShared) {
			const parts = event.data.split('|');
			if (!parts[0] || !parts[1]) {
				return
			}
			try {
				if (await crypto.subtle.verify({
						name: 'RSASSA-PKCS1-v1_5'
					}, await crypto.subtle.importKey('spki', Buffer.from(this.config.rsaPublic, 'base64'), {
						name: 'RSASSA-PKCS1-v1_5',
						hash: {
							name: 'SHA-256'
						}
					}, false, ['verify']), Buffer.from(parts[1], 'base64'), Buffer.from(parts[0], 'hex')) === true) {
					this.serverShared = Buffer.from(await crypto.subtle.deriveBits({
						name: 'ECDH',
						namedCurve: 'P-384',
						public: await crypto.subtle.importKey('raw', Buffer.from(parts[0], 'hex'), {
							name: 'ECDH',
							namedCurve: 'P-384'
						}, true, [])
					}, this.serverKeys.privateKey, 384)).slice(8, 40);
					const joinPacket = {
						a: 'j',
						p: this.credentials.channel
					};
					if (this.credentials.rid) joinPacket.r = this.credentials.rid;
					if (this.credentials.ownerSecret) joinPacket.s = this.credentials.ownerSecret;
					if (this.credentials.deviceId) joinPacket.d = this.credentials.deviceId;
					// Tag-derived rooms identify themselves so the server can
					// refuse unregistered tags and expired day windows.
					if (this.credentials.tagId) {
						joinPacket.t = this.credentials.tagId;
						joinPacket.v = this.credentials.tagVersion || 1;
						if (this.credentials.tagProof) joinPacket.x = this.credentials.tagProof;
					}
					if (this.credentials.dayIndex !== null) joinPacket.i = this.credentials.dayIndex;
					this.sendMessage(this.encryptServerMessage(joinPacket, this.serverShared));
					if (this.callbacks.onServerSecured) {
						try {
							this.callbacks.onServerSecured()
						} catch (error) {
							this.logEvent('onMessage-server-secured-callback', error, 'error')
						}
					}
				}
			} catch (error) {
				this.logEvent('onMessage', error, 'error')
			}
			return
		}
		const serverDecrypted = this.decryptServerMessage(event.data, this.serverShared);
		this.logEvent('onMessage-server-decrypted', serverDecrypted);
		if (!this.isObject(serverDecrypted) || !this.isString(serverDecrypted.a)) {
			return
		}
		if (serverDecrypted.a === 'l' && this.isArray(serverDecrypted.p)) {
			// The server includes our own id as `s`. Remember it so the UI can
			// mark "me" and exclude self from private-chat targets.
			if (this.isString(serverDecrypted.s)) {
				this.myClientId = serverDecrypted.s;
			}
			// Room settings the server tells us about (owner status, sharing, lifetime)
			this.roomInfo = {
				owner: serverDecrypted.ow === true,
				claimed: serverDecrypted.nc === true,
				noShare: serverDecrypted.ns === true,
				ttlHours: Number(serverDecrypted.ttl) || 0,
				// Tag mode details, when the room came from a stable tag link.
				tag: serverDecrypted.tg || null,
				// Set when the server refused the room because the tag is
				// unknown, disabled, or its day window has passed.
				tagReason: serverDecrypted.tr || null
			};
			try {
				for (const clientId in this.channel) {
					if (serverDecrypted.p.indexOf(clientId) < 0) {
						delete(this.channel[clientId])
					}
				}
				let payloads = {};
				for (const clientId of serverDecrypted.p) {
					if (!this.channel[clientId]) {
						this.channel[clientId] = {
							username: null,
							keys: this.clientEc.genKeyPair(),
							shared: null,
						};
						payloads[clientId] = this.channel[clientId].keys.getPublic('hex')
					}
				}
				if (Object.keys(payloads).length > 0) {
					this.sendMessage(this.encryptServerMessage({
						a: 'w',
						p: payloads,
					}, this.serverShared))
				}
			} catch (error) {
				this.logEvent('onMessage-list', error, 'error')
			}
			if (this.callbacks.onClientList) {
				let clients = [];
				for (const clientId in this.channel) {
					if (this.channel[clientId].shared && this.channel[clientId].username) {
						clients.push({
							clientId: clientId,
							username: this.channel[clientId].username
						})
					}
				}
				try {
					this.callbacks.onClientList(clients, this.myClientId || null, this.roomInfo || null)
				} catch (error) {
					this.logEvent('onMessage-client-list-callback', error, 'error')
				}
			}
			return
		}
		// A freshly redeemed CLAIM_TOKEN is exchanged for a random owner secret.
		// It arrives once, over the encrypted channel, and must be saved locally.
		if (serverDecrypted.a === 'owner' && this.isString(serverDecrypted.p)) {
			if (this.callbacks.onOwnerSecret) {
				try { this.callbacks.onOwnerSecret(serverDecrypted.p) } catch (error) { this.logEvent('onMessage-owner-callback', error, 'error') }
			}
			return
		}
		// Offline messages waiting for us / reply to one we left
		if (serverDecrypted.a === 'b' && this.isArray(serverDecrypted.p)) {
			if (this.callbacks.onMailbox) {
				try { this.callbacks.onMailbox(serverDecrypted.p) } catch (error) { this.logEvent('onMessage-mailbox-callback', error, 'error') }
			}
			return
		}
		if (serverDecrypted.a === 'h') {
			if (this.callbacks.onMailboxHistory) {
				try { this.callbacks.onMailboxHistory(serverDecrypted) } catch (error) { this.logEvent('onMessage-mailbox-history-callback', error, 'error') }
			}
			return
		}
		if (serverDecrypted.a === 'q') {
			if (this.callbacks.onMailboxReply) {
				try { this.callbacks.onMailboxReply(serverDecrypted) } catch (error) { this.logEvent('onMessage-mailbox-reply-callback', error, 'error') }
			}
			return
		}
		if (!this.isString(serverDecrypted.p) || !this.isString(serverDecrypted.c)) {
			return
		}
		if (serverDecrypted.a === 'c' && (!this.channel[serverDecrypted.c] || !this.channel[serverDecrypted.c].shared)) {
			try {
				if (!this.channel[serverDecrypted.c]) {
					this.channel[serverDecrypted.c] = {
						username: null,
						keys: this.clientEc.genKeyPair(),
						shared: null,
					};
					this.sendMessage(this.encryptServerMessage({
						a: 'c',
						p: this.channel[serverDecrypted.c].keys.getPublic('hex'),
						c: serverDecrypted.c
					}, this.serverShared))
				}
				this.channel[serverDecrypted.c].shared = Buffer.from(this.xorHex(this.channel[serverDecrypted.c].keys.derive(this.clientEc.keyFromPublic(serverDecrypted.p, 'hex').getPublic()).toString('hex').padEnd(64, '8').substr(0, 64), this.credentials.password), 'hex');
				this.sendMessage(this.encryptServerMessage({
					a: 'c',
					p: this.encryptClientMessage({
						a: 'u',
						p: this.credentials.username
					}, this.channel[serverDecrypted.c].shared),
					c: serverDecrypted.c
				}, this.serverShared))
			} catch (error) {
				this.logEvent('onMessage-client', error, 'error')
			}
			return
		}
		if (serverDecrypted.a === 'c' && this.channel[serverDecrypted.c] && this.channel[serverDecrypted.c].shared) {
			const clientDecrypted = this.decryptClientMessage(serverDecrypted.p, this.channel[serverDecrypted.c].shared);
			this.logEvent('onMessage-client-decrypted', clientDecrypted);
			if (!this.isObject(clientDecrypted) || !this.isString(clientDecrypted.a)) {
				return
			}
			if (clientDecrypted.a === 'u' && this.isString(clientDecrypted.p) && clientDecrypted.p.match(/\S+/)) {
				// Accept both the first name exchange and later renames.
				const ch = this.channel[serverDecrypted.c];
				const newUsername = clientDecrypted.p.trim().slice(0, 15);
				if (!ch || !newUsername || ch.username === newUsername) return;
				const isRename = !!ch.username;
				ch.username = newUsername;
				if (this.callbacks.onClientSecured) {
					try {
						this.callbacks.onClientSecured({
							clientId: serverDecrypted.c,
							username: newUsername,
							renamed: isRename
						})
					} catch (error) {
						this.logEvent('onMessage-client-secured-callback', error, 'error')
					}
				}
				return
			}			if (!this.channel[serverDecrypted.c].username) {
				return
			}
			if (clientDecrypted.a === 'm' && this.isString(clientDecrypted.t) && (this.isString(clientDecrypted.d) || this.isObject(clientDecrypted.d))) {
				if (this.callbacks.onClientMessage) {
					try {
						this.callbacks.onClientMessage({
							clientId: serverDecrypted.c,
							username: this.channel[serverDecrypted.c].username,
							type: clientDecrypted.t,
							data: clientDecrypted.d
						})
					} catch (error) {
						this.logEvent('onMessage-client-message-callback', error, 'error')
					}
				}
				return
			}
		}
	}

	// WebSocket error event handler
	// WebSocket 错误事件处理
	async onError(event) {
		this.logEvent('onError', event, 'error');
		this.disconnect();
		if (this.credentials) {
			this.startReconnect()
		}
		if (this.callbacks.onServerClosed) {
			try {
				this.callbacks.onServerClosed()
			} catch (error) {
				this.logEvent('onError-server-closed-callback', error, 'error')
			}
		}
	}

	// WebSocket close event handler
	// WebSocket 关闭事件处理
	async onClose(event) {
		this.logEvent('onClose', event);
		this.disconnect();
		// 4400 bad room, 4403 not on the allow-list, 4404 unknown room/tag,
		// 4405 tag disabled, 4406 tag day window expired, 4407 outside opening
		// hours, 4412 sticker reset, 4410 closed by its owner, 4411 expired,
		// 4429 node full, 4430 node disabled by its owner.
		// None of these succeed on a retry.
		if (event && [4400, 4403, 4404, 4405, 4406, 4407, 4410, 4411, 4412, 4429, 4430].includes(event.code)) {
			const denyCode = event.code;
			this.credentials = null;
			this.stopReconnect();
			if (this.callbacks.onRoomDenied) {
				try {
					this.callbacks.onRoomDenied(denyCode)
				} catch (error) {
					this.logEvent('onClose-room-denied-callback', error, 'error')
				}
			}
			return
		}
		if (this.credentials) {
			this.startReconnect()
		}
		if (this.callbacks.onServerClosed) {
			try {
				this.callbacks.onServerClosed()
			} catch (error) {
				this.logEvent('onClose-server-closed-callback', error, 'error')
			}
		}
	}

	// Log events for debugging
	// 记录事件日志用于调试
	logEvent(source, message, level) {
		if (!this.config.debug) return;
		let safeMessage = message;
		if (source === 'onMessage' && typeof message === 'string') {
			safeMessage = { bytes: message.length };
		} else if (source === 'onMessage-client-decrypted' || source === 'onMessage-server-decrypted') {
			safeMessage = { action: message && message.a ? message.a : '' };
		}
		const date = new Date(),
			dateString = date.getFullYear() + '-' + ('0' + (date.getMonth() + 1)).slice(-2) + '-' + ('0' + date.getDate()).slice(-2) + ' ' + ('0' + date.getHours()).slice(-2) + ':' + ('0' + date.getMinutes()).slice(-2) + ':' + ('0' + date.getSeconds()).slice(-2);
		console.log('[' + dateString + ']', (level ? level.toUpperCase() : 'INFO'), source + (safeMessage ? ':' : ''), (safeMessage ? safeMessage : ''))
	}

	// Check if connection is open
	// 检查连接是否已打开
	isOpen() {
		return (this.connection && this.connection.readyState && this.connection.readyState === WebSocket.OPEN ? true : false)
	}

	// Check if connection is closed
	// 检查连接是否已关闭
	isClosed() {
		return (!this.connection || !this.connection.readyState || this.connection.readyState === WebSocket.CLOSED ? true : false)
	}

	// Start reconnect timer
	// 启动重连定时器
	startReconnect() {
		this.stopReconnect();
		this.logEvent('startReconnect');
		this.reconnect = setTimeout(() => {
			this.reconnect = null;
			this.connect()
		}, this.config.reconnectDelay)
	}

	// Stop reconnect timer
	// 停止重连定时器
	stopReconnect() {
		if (this.reconnect) {
			this.logEvent('stopReconnect');
			clearTimeout(this.reconnect);
			this.reconnect = null
		}
	}

	// Start ping timer
	// 启动心跳定时器
	startPing() {
		this.stopPing();
		this.logEvent('startPing');
		this.ping = setInterval(() => {
			this.sendMessage('ping')
		}, this.config.pingInterval)
	}

	// Stop ping timer
	// 停止心跳定时器
	stopPing() {
		if (this.ping) {
			this.logEvent('stopPing');
			clearInterval(this.ping);
			this.ping = null
		}
	}

	// Disconnect from server
	// 从服务器断开连接
	disconnect() {
		this.stopReconnect();
		this.stopPing();
		if (!this.isClosed()) {
			try {
				this.logEvent('disconnect');
				this.connection.close()
			} catch (error) {
				this.logEvent('disconnect', error, 'error')
			}
		}
	}

	// Send a message to the server
	// 向服务器发送消息
	sendMessage(message) {
		try {
			if (this.isOpen()) {
				this.connection.send(message);
				return (true)
			}
		} catch (error) {
			this.logEvent('sendMessage', error, 'error')
		}
		return (false)
	}

	// Owner-only actions ('close' | 'noshare' | 'ttl'). The server re-checks
	// the secret on every call, so a stolen session id alone is not enough.
	sendOwnerOp(kind, value) {
		if (!this.serverShared || !this.credentials || !this.credentials.ownerSecret) return false;
		return this.sendMessage(this.encryptServerMessage({
			a: 'o', k: kind, v: value, s: this.credentials.ownerSecret
		}, this.serverShared));
	}

	// Leave an encrypted offline message / delete ones the owner has read
	putMailbox(blob, requestId) {
		if (!this.serverShared) return false;
		return this.sendMessage(this.encryptServerMessage({ a: 'p', m: blob, i: requestId }, this.serverShared));
	}
	// Reading does not delete. Only the node owner may delete, and the Worker
	// refuses anyone else, so this never runs on its own after a read.
	// `day` names an earlier rotation period of this tag (history notes); leave
	// it out for notes of the room we are in.
	deleteMailbox(ids, requestId, day, version) {
		if (!this.serverShared || !ids || !ids.length) return false;
		const msg = { a: 'k', p: ids, i: requestId };
		if (day !== undefined && day !== null) msg.d = day;
		if (version !== undefined && version !== null) msg.v = version;
		return this.sendMessage(this.encryptServerMessage(msg, this.serverShared));
	}
	// Owner only: ask for notes left in earlier rotation periods of this tag.
	requestMailboxHistory(requestId, cursor) {
		if (!this.serverShared) return false;
		const msg = { a: 'h', i: requestId };
		if (Number.isInteger(cursor) && cursor > 0) msg.c = cursor;
		return this.sendMessage(this.encryptServerMessage(msg, this.serverShared));
	}

	// Send a message to all channels
	// 向所有频道发送消息
	// `requestId` asks the Worker for a receipt ('msg' reply): used by visitors of
	// a doorbell tag so a message sent as the owner drops offline is not lost.
	sendChannelMessage(type, data, requestId) {
		if (this.serverShared) {
			try {
				let payloads = {};
				for (const clientId in this.channel) {
					if (this.channel[clientId].shared && this.channel[clientId].username) {
						payloads[clientId] = this.encryptClientMessage({
							a: 'm',
							t: type,
							d: data
						}, this.channel[clientId].shared);
						if (payloads[clientId].length === 0) {
							return (false)
						}
					}
				}
				if (Object.keys(payloads).length > 0) {
					const wire = { a: 'w', p: payloads };
					if (requestId) wire.i = String(requestId).slice(0, 64);
					const payload = this.encryptServerMessage(wire, this.serverShared);
					if (!this.isOpen() || payload.length === 0 || payload.length > (8 * 1024 * 1024)) {
						return (false)
					}
					this.connection.send(payload)
				}
				return (true)
			} catch (error) {
				this.logEvent('sendChannelMessage', error, 'error')
			}
		}
		return (false)
	}

	// Encrypt a message for the server (ChaCha20-Poly1305).
	// 加密发送给服务器的消息（ChaCha20-Poly1305，带消息认证码）。
	encryptServerMessage(message, key) {
		try {
			const plain = new Uint8Array(Buffer.from(JSON.stringify(message), 'utf8'));
			return seal(this.asKeyBytes(key), plain);
		} catch (error) {
			this.logEvent('encryptServerMessage', error, 'error')
		}
		return ''
	}

	// Decrypt a message from the server. Returns {} when the tag does not
	// verify, which the caller treats as "not a valid packet" and ignores.
	// 解密来自服务器的消息；认证失败返回 {}，调用方按无效包丢弃。
	decryptServerMessage(message, key) {
		try {
			const plain = open(this.asKeyBytes(key), message);
			if (!plain) return {};
			return JSON.parse(Buffer.from(plain).toString('utf8'));
		} catch (error) {
			this.logEvent('decryptServerMessage', error, 'error')
		}
		return {}
	}

	// Encrypt a message for a client (ChaCha20-Poly1305).
	// 加密发送给客户端的消息（ChaCha20-Poly1305，带消息认证码）。
	encryptClientMessage(message, key) {
		try {
			const plain = new Uint8Array(Buffer.from(JSON.stringify(message), 'utf8'));
			return seal(this.asKeyBytes(key), plain);
		} catch (error) {
			this.logEvent('encryptClientMessage', error, 'error')
		}
		return ''
	}

	// Decrypt a message from a client. Returns {} when the tag does not verify.
	// 解密来自客户端的消息；认证失败返回 {}。
	decryptClientMessage(message, key) {
		try {
			const plain = open(this.asKeyBytes(key), message);
			if (!plain) return {};
			return JSON.parse(Buffer.from(plain).toString('utf8'));
		} catch (error) {
			this.logEvent('decryptClientMessage', error, 'error')
		}
		return {}
	}

	// Both shared secrets are stored as Buffers; the AEAD wants a Uint8Array
	// view over exactly 32 bytes.
	asKeyBytes(key) {
		if (key instanceof Uint8Array) return key;
		return new Uint8Array(key.buffer, key.byteOffset, key.byteLength);
	}

	// XOR two hex strings
	// 对两个十六进制字符串进行异或
	xorHex(a, b) {
		let result = '',
			hexLength = Math.min(a.length, b.length);
		for (let i = 0; i < hexLength; ++i) {
			result += (parseInt(a.charAt(i), 16) ^ parseInt(b.charAt(i), 16)).toString(16)
		}
		return (result)
	}

	// Check if value is a string
	// 检查值是否为字符串
	isString(value) {
		return (value && Object.prototype.toString.call(value) === '[object String]' ? true : false)
	}

	// Check if value is an array
	// 检查值是否为数组
	isArray(value) {
		return (value && Object.prototype.toString.call(value) === '[object Array]' ? true : false)
	}

	// Check if value is an object
	// 检查值是否为对象
	isObject(value) {
		return (value && Object.prototype.toString.call(value) === '[object Object]' ? true : false)
	}

	// Handle the server public key.
	// 处理服务器公钥。
	//
	// The old code trusted whatever key arrived and silently overwrote the
	// stored one, so a hijacked Worker or DNS entry could MITM the whole server
	// channel on any reconnect. Now:
	//   - the key's SHA-256 fingerprint is pinned on first use,
	//   - a later change is refused unless it matches an explicit pin from
	//     config (build-time) or the owner confirms a rotation,
	//   - the fingerprint is exposed so the admin panel can display it.
	async handleServerKey(serverKey) {
		this.logEvent('handleServerKey', 'Received server key');
		if (!this.isString(serverKey) || !serverKey) return false;

		const fingerprint = await this.keyFingerprint(serverKey);
		if (!fingerprint) return false;

		const configuredPin = (this.config.pinnedServerKeyFingerprint || '').trim();
		let storedPin = null;
		try { storedPin = localStorage.getItem(this.SERVER_KEY_STORAGE); } catch (e) { /* private mode */ }

		if (configuredPin && configuredPin !== fingerprint) {
			// A build-time pin exists and this key does not match it. Refuse.
			this.serverKeyMismatch = { expected: configuredPin, got: fingerprint };
			this.logEvent('handleServerKey', 'pinned fingerprint mismatch', 'error');
			return false;
		}

		if (!configuredPin && storedPin && storedPin !== fingerprint) {
			// The key changed since we last talked to this node. Do not silently
			// accept it: surface it and refuse, so the owner can confirm.
			this.serverKeyMismatch = { expected: storedPin, got: fingerprint };
			this.logEvent('handleServerKey', 'server key changed', 'error');
			return false;
		}

		try { localStorage.setItem(this.SERVER_KEY_STORAGE, fingerprint); } catch (e) { /* private mode */ }
		this.serverKeyFingerprint = fingerprint;
		this.config.rsaPublic = serverKey;
		this.serverKeyMismatch = null;
		return true;
	}

	// SHA-256 fingerprint of the SPKI public key, as lowercase hex.
	async keyFingerprint(serverKey) {
		try {
			const bytes = Buffer.from(serverKey, 'base64');
			const digest = await crypto.subtle.digest('SHA-256', bytes);
			return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
		} catch (error) {
			this.logEvent('keyFingerprint', error, 'error');
			return null;
		}
	}
};

if (typeof window !== 'undefined') {
	window.NodeCrypt = NodeCrypt
}