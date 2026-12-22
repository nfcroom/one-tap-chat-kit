// Idle auto-exit: leave every room after a period with no activity.
// Activity = typing, tapping, scrolling, sending, or a message arriving.
// The setting lives in Settings → Auto-exit (default 30 minutes, 0 = off).

const DEFAULT_MINUTES = 30;
let lastActivity = Date.now();
let timer = null;

export function getIdleMinutes() {
	try {
		const s = JSON.parse(localStorage.getItem('settings') || '{}');
		const v = Number(s.idleMinutes);
		return Number.isFinite(v) && v >= 0 ? v : DEFAULT_MINUTES;
	} catch (e) {
		return DEFAULT_MINUTES;
	}
}

export function markActivity() {
	lastActivity = Date.now();
}

function check() {
	const minutes = getIdleMinutes();
	if (!minutes || typeof window.__ncHasRooms !== 'function' || !window.__ncHasRooms()) {
		lastActivity = Date.now();       // nothing to leave; keep the clock fresh
		return;
	}
	if (Date.now() - lastActivity < minutes * 60 * 1000) return;
	try { sessionStorage.setItem('nfc_idle', String(minutes)); } catch (e) { /* private mode */ }
	location.reload();                 // closes every socket and clears all chat from memory
}

export function startIdleWatch() {
	if (timer) return;
	['pointerdown', 'keydown', 'touchstart', 'wheel', 'input'].forEach((ev) => {
		window.addEventListener(ev, markActivity, { passive: true, capture: true });
	});
	document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
	timer = setInterval(check, 20 * 1000);
}

// Returns the minutes of the idle exit that just happened, once.
export function consumeIdleNotice() {
	try {
		const v = sessionStorage.getItem('nfc_idle');
		if (v) sessionStorage.removeItem('nfc_idle');
		return v ? Number(v) : 0;
	} catch (e) {
		return 0;
	}
}
