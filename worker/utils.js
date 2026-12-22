import crypto from 'node:crypto';
import { seal, open } from '../client/js/util.aead.js';

// NodeCrypt server helpers.
//
// The transport cipher used to be AES-256-CBC with hand-rolled zero padding and
// no MAC, which let a relay flip ciphertext bits undetected. It is now
// ChaCha20-Poly1305 (the same implementation the browser uses, so there is one
// cipher to audit). Wire format: v2|<nonce>|<ct>|<tag>.

export const generateRSAKeyPair = async () => {
	try {
		console.log('Generating new RSA keypair...');

		return new Promise((resolve, reject) => {
			crypto.generateKeyPair('rsa', {
				modulusLength: 2048,
				publicKeyEncoding: {
					type: 'spki',
					format: 'pem'
				},
				privateKeyEncoding: {
					type: 'pkcs8',
					format: 'pem'
				}
			}, (err, publicKey, privateKey) => {
				if (err) {
					reject(err);
					return;
				}
				const rsaPublic = publicKey
					.replace(/-----BEGIN PUBLIC KEY-----/, '')
					.replace(/-----END PUBLIC KEY-----/, '')
					.replace(/\n/g, '');
				resolve({ rsaPublic, rsaPrivate: privateKey });
			});
		});
	} catch (error) {
		console.error('Error generating RSA key pair:', error);
		throw error;
	}
};

export const generateClientId = () => {
	try {
		return crypto.randomBytes(8).toString('hex');
	} catch (error) {
		logEvent('generateClientId', error, 'error');
		return null;
	}
};

// A short URL-safe random id, used for tag ids and report ids.
export const randomId = (bytes = 8) => {
	// Fail closed: there is no fallback value. If secure randomness is not
	// available the operation that asked for an id stops with an error.
	try {
		return crypto.randomBytes(bytes).toString('base64url');
	} catch (error) {
		logEvent('randomId', error, 'error');
		throw new Error('secure_random_unavailable');
	}
};

function toKeyBytes(key) {
	if (key instanceof Uint8Array) return key;
	if (Buffer.isBuffer(key)) return new Uint8Array(key);
	if (key && key.buffer) return new Uint8Array(key.buffer, key.byteOffset, key.byteLength);
	throw new Error('bad key');
}

// Authenticated encryption for the client <-> server channel.
// Returns '' on failure so callers can detect it (the old code did the same and
// callers check for an empty string before sending).
export const encryptMessage = (message, key) => {
	try {
		const plain = new Uint8Array(Buffer.from(JSON.stringify(message), 'utf8'));
		return seal(toKeyBytes(key), plain);
	} catch (error) {
		logEvent('encryptMessage', error, 'error');
		return '';
	}
};

// Returns null when the tag does not verify. Callers MUST treat null as
// "drop this message" — never as an empty object, which would let a forged
// packet fall through to the action handlers.
export const decryptMessage = (message, key) => {
	try {
		const plain = open(toKeyBytes(key), message);
		if (!plain) return null;
		return JSON.parse(Buffer.from(plain).toString('utf8'));
	} catch (error) {
		logEvent('decryptMessage', error, 'error');
		return null;
	}
};

// Production logging policy: debug events are never emitted.
const DEBUG_LOGS = false;

export const logEvent = (source, message, level) => {
	if (level !== 'debug' || DEBUG_LOGS) {
		const date = new Date(),
			dateString = date.getFullYear() + '-' +
			('0' + (date.getMonth() + 1)).slice(-2) + '-' +
			('0' + date.getDate()).slice(-2) + ' ' +
			('0' + date.getHours()).slice(-2) + ':' +
			('0' + date.getMinutes()).slice(-2) + ':' +
			('0' + date.getSeconds()).slice(-2);

		console.log('[' + dateString + ']', (level ? level.toUpperCase() : 'INFO'), source + (message ? ':' : ''), (message ? message : ''));
	}
};

export const getTime = () => new Date().getTime();

// SHA-256 as lowercase hex — matches the client's js-sha256 output, which is
// what the room "channel" is derived from.
export const sha256Hex = (value) => {
	try {
		return crypto.createHash('sha256').update(String(value)).digest('hex');
	} catch (error) {
		logEvent('sha256Hex', error, 'error');
		return null;
	}
};

// Constant-time string comparison, for anything compared against a secret.
export const safeEqual = (a, b) => {
	const sa = String(a || ''), sb = String(b || '');
	if (sa.length !== sb.length) return false;
	let diff = 0;
	for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
	return diff === 0;
};

export const isString = (value) => (
	value && Object.prototype.toString.call(value) === '[object String]' ? true : false
);

export const isArray = (value) => (
	value && Object.prototype.toString.call(value) === '[object Array]' ? true : false
);

export const isObject = (value) => (
	value && Object.prototype.toString.call(value) === '[object Object]' ? true : false
);
