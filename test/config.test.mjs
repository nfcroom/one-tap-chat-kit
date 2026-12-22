// Unit tests for the tag rotation and validity rules.
// These are the rules that decide which room a tap lands in, so they need to be
// exact: an off-by-one here silently puts people in yesterday's room, or lets a
// stale link work forever.
import {
	sanitizeTagInput, currentDayIndex, isDayIndexValid, tagRoomName,
	DEFAULT_TAG, DEFAULT_BRAND, sanitizeBrand, LIMITS
} from '../worker/config.js';

let pass = 0, fail = 0;
function ok(name, cond, extra) {
	if (cond) { pass++; console.log('  PASS', name); }
	else { fail++; console.log('  FAIL', name, extra === undefined ? '' : extra); }
}
function eq(name, a, b) {
	ok(name, JSON.stringify(a) === JSON.stringify(b), '\n    got  ' + JSON.stringify(a) + '\n    want ' + JSON.stringify(b));
}

console.log('sanitizeTagInput');
{
	const t = sanitizeTagInput({ label: '  Front desk  ', mode: 'daily', validDays: 3 }, null);
	eq('trims label', t.label, 'Front desk');
	eq('keeps mode', t.mode, 'daily');
	eq('keeps validDays', t.validDays, 3);
	eq('daily defaults rotationHours to 24', t.rotationHours, 24);

	const fixed = sanitizeTagInput({ mode: 'fixed' }, null);
	eq('fixed zeroes rotationHours', fixed.rotationHours, 0);

	const weekly = sanitizeTagInput({ mode: 'weekly' }, null);
	eq('weekly sets 168h', weekly.rotationHours, 168);

	const clamped = sanitizeTagInput({ validDays: 999999, rotateHour: 99, tzOffsetMinutes: 99999 }, null);
	eq('validDays clamped', clamped.validDays, LIMITS.validDaysMax);
	eq('rotateHour clamped', clamped.rotateHour, LIMITS.rotateHourMax);
	eq('tz clamped', clamped.tzOffsetMinutes, LIMITS.tzOffsetMax);

	const bad = sanitizeTagInput({ mode: 'nonsense', validDays: 'abc', enabled: 'yes' }, null);
	eq('unknown mode ignored', bad.mode, 'daily');
	eq('non-numeric validDays ignored', bad.validDays, 1);
	eq('enabled coerced to boolean', bad.enabled, true);

	const kept = sanitizeTagInput({ label: 'New' }, { mode: 'weekly', validDays: 5, id: 'abc' });
	eq('partial update keeps mode', kept.mode, 'weekly');
	eq('partial update keeps validDays', kept.validDays, 5);

	const longLabel = sanitizeTagInput({ label: 'x'.repeat(200) }, null);
	eq('label truncated', longLabel.label.length, LIMITS.labelMax);
}

console.log('\ncurrentDayIndex');
{
	// The day index is an absolute count since the Unix epoch, not relative to
	// anything, so tests compare differences rather than absolute values.
	const tag = { mode: 'daily', rotationHours: 24, tzOffsetMinutes: 0, rotateHour: 0 };
	const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
	const base = currentDayIndex(tag, t0);
	eq('same day later', currentDayIndex(tag, t0 + 12 * 3600e3), base);
	eq('next day', currentDayIndex(tag, t0 + 24 * 3600e3), base + 1);
	eq('just before next day', currentDayIndex(tag, t0 + 24 * 3600e3 - 1), base);

	// A timezone offset must shift the boundary, not the period length.
	const tz = { mode: 'daily', rotationHours: 24, tzOffsetMinutes: 480, rotateHour: 0 };  // UTC+8
	const tzBase = currentDayIndex(tz, t0);
	eq('UTC+8 at 00:00Z', currentDayIndex(tz, t0), tzBase);
	// 2026-01-01 16:00 UTC is 2026-01-02 00:00 in UTC+8, so it rolls over there.
	eq('UTC+8 at 16:00Z rolls over', currentDayIndex(tz, t0 + 16 * 3600e3), tzBase + 1);
	eq('UTC+8 at 15:59Z still same day', currentDayIndex(tz, t0 + 16 * 3600e3 - 1), tzBase);

	// rotateHour delays the rollover within the local day.
	const rot = { mode: 'daily', rotationHours: 24, tzOffsetMinutes: 0, rotateHour: 8 };
	const rotBase = currentDayIndex(rot, t0 + 8 * 3600e3);
	eq('rotateHour=8 at 07:59Z is previous day', currentDayIndex(rot, t0 + 8 * 3600e3 - 1), rotBase - 1);
	eq('rotateHour=8 at 08:00Z is new day', currentDayIndex(rot, t0 + 8 * 3600e3), rotBase);

	eq('fixed mode has no day index', currentDayIndex({ mode: 'fixed', rotationHours: 0 }), null);

	const hourly = { mode: 'daily', rotationHours: 1, tzOffsetMinutes: 0, rotateHour: 0 };
	const hBase = currentDayIndex(hourly, t0);
	eq('hourly rotation advances per hour', currentDayIndex(hourly, t0 + 5 * 3600e3), hBase + 5);
}

console.log('\nisDayIndexValid');
{
	const now = Date.UTC(2026, 5, 15, 12, 0, 0);
	const tag = { mode: 'daily', rotationHours: 24, tzOffsetMinutes: 0, rotateHour: 0, validDays: 1 };
	const today = currentDayIndex(tag, now);

	ok('today is valid', isDayIndexValid(tag, today, now));
	ok('yesterday is not valid with validDays=1', !isDayIndexValid(tag, today - 1, now));
	ok('tomorrow is not valid', !isDayIndexValid(tag, today + 1, now));

	const week = Object.assign({}, tag, { validDays: 7 });
	ok('6 days back valid with validDays=7', isDayIndexValid(week, today - 6, now));
	ok('7 days back invalid with validDays=7', !isDayIndexValid(week, today - 7, now));

	const forever = Object.assign({}, tag, { validDays: 0 });
	ok('validDays=0 never expires', isDayIndexValid(forever, today - 5000, now));
	ok('validDays=0 still rejects the future', !isDayIndexValid(forever, today + 1, now));

	const fixed = { mode: 'fixed', rotationHours: 0, validDays: 1 };
	ok('fixed mode accepts null day index', isDayIndexValid(fixed, null, now));

	ok('unknown tag is invalid', !isDayIndexValid(null, 1, now));

	// Weekly rotation with validDays=1 means "this week's room only".
	const wk = { mode: 'weekly', rotationHours: 168, tzOffsetMinutes: 0, rotateHour: 0, validDays: 1 };
	const wkNow = currentDayIndex(wk, now);
	ok('weekly: current window valid', isDayIndexValid(wk, wkNow, now));
	ok('weekly: previous window invalid', !isDayIndexValid(wk, wkNow - 1, now));

	// validDays is in DAYS, so an hourly tag with validDays=1 stays open for a
	// whole day (24 one-hour windows), not a single hour.
	const hr = { mode: 'daily', rotationHours: 1, tzOffsetMinutes: 0, rotateHour: 0, validDays: 1 };
	const hrNow = currentDayIndex(hr, now);
	ok('hourly: current hour valid', isDayIndexValid(hr, hrNow, now));
	ok('hourly: 23 hours back still valid', isDayIndexValid(hr, hrNow - 23, now));
	ok('hourly: 24 hours back invalid', !isDayIndexValid(hr, hrNow - 24, now));
	const hr2 = Object.assign({}, hr, { validDays: 2 });
	ok('hourly: validDays=2 covers 48 periods', isDayIndexValid(hr2, hrNow - 47, now));
	ok('hourly: validDays=2 excludes 48 back', !isDayIndexValid(hr2, hrNow - 48, now));
}

console.log('\ntagRoomName');
{
	eq('fixed tag room', tagRoomName('abc123', null), 'Tabc123');
	eq('daily tag room', tagRoomName('abc123', 42), 'Tabc123-42');
	eq('undefined day index falls back to fixed', tagRoomName('abc123', undefined), 'Tabc123');
	// Two different tags must never collide, and neither must two days.
	const names = new Set();
	for (const id of ['aaa111', 'bbb222']) {
		for (let d = 0; d < 100; d++) names.add(tagRoomName(id, d));
	}
	eq('room names are distinct', names.size, 200);
}

console.log('\nsanitizeBrand');
{
	const b = sanitizeBrand({ name: '  Acme Chat  ', footer: '' }, null);
	eq('trims name', b.name, 'Acme Chat');
	// An empty string is a deliberate choice (no footer), so it must survive.
	eq('empty footer preserved', b.footer, '');

	const d = sanitizeBrand(null, null);
	eq('null input returns defaults', d.name, DEFAULT_BRAND.name);

	const partial = sanitizeBrand({ name: 'X' }, { tagline: 'keep me' });
	eq('partial keeps other fields', partial.tagline, 'keep me');

	const nonString = sanitizeBrand({ name: 123, tagline: {} }, null);
	eq('non-string ignored', nonString.name, DEFAULT_BRAND.name);

	const long = sanitizeBrand({ name: 'y'.repeat(1000) }, null);
	eq('name truncated to 400', long.name.length, 400);
}

console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILURES') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
