import { deviceRefKey } from '$lib/deviceRef';
import { B_DAYS, DAY_MS, HISTORY_DAYS } from './pulseRoutine';

/**
 * The window arithmetic behind /api/pulse, split out of the route so it can be
 * unit-tested: SvelteKit rejects any export from a +server.ts that is not an
 * HTTP verb, so these cannot live there.
 *
 * These were WRONG twice, and both times the failure was silent — the page
 * rendered, the API answered 200, and the window simply matched no rows.
 * shiftDay's first version walked a negative offset with a forward-only helper,
 * so "the 7 days ending today" resolved to a date six weeks ahead. Hence the
 * tests: month, year, leap day and both DST transitions.
 */

/** Signed whole-day difference between two YYYY-MM-DD labels. */
export function dayDelta(from: string, to: string): number {
	return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Window length: default 7, hard cap 31. A 31-day scan is ~3.5 s against
 * km_pruned, so the cap is a cost bound rather than a display preference. A read of the
 * kept figures goes in pieces and takes any window (`max`).
 */
export function clampDays(raw: string | null, max = 31): number {
	const n = raw === null ? 7 : Number(raw);
	if (!Number.isFinite(n)) return 7;
	return Math.max(1, Math.min(max, Math.floor(n)));
}

/**
 * `offset` days from `day` (YYYY-MM-DD) in `timeZone`. Calendar arithmetic, not
 * millisecond arithmetic: a local day is 23 or 25 hours across a DST transition,
 * so "+24 h" can return the same label twice a year.
 *
 * Walks one day at a time and returns as soon as the accumulated label is
 * `offset` days from the start, checking by dayDelta rather than by comparing
 * label strings — those sort lexicographically, so "2026-10-01" < "2026-09-30"
 * and a sign test on them inverts at every month boundary.
 */
export function shiftDay(timeZone: string, day: string, offset: number): string {
	let label = day;
	// Bounded: each step moves a whole day, so the walk needs at most |offset|
	// passes whatever the caller's window length (ranges reach back months).
	for (let i = 0; i < Math.abs(offset) + 4; i++) {
		if (dayDelta(day, label) === offset) return label;
		label = dayDelta(day, label) < offset ? nextLocalDay(timeZone, label) : prevLocalDay(label);
	}
	return label;
}

/** The local day label after `day` (YYYY-MM-DD). */
export function nextLocalDay(timeZone: string, day: string): string {
	const d = new Date(`${day}T00:00:00Z`);
	if (isNaN(d.getTime())) return day;
	d.setUTCDate(d.getUTCDate() + 1);
	return d.toISOString().slice(0, 10);
}

/** The local day label before `day` (YYYY-MM-DD). */
export function prevLocalDay(day: string): string {
	const d = new Date(`${day}T00:00:00Z`);
	if (isNaN(d.getTime())) return day;
	d.setUTCDate(d.getUTCDate() - 1);
	return d.toISOString().slice(0, 10);
}

/** YYYY-MM-DD of an instant, as seen in `timeZone`. */
export function isoDate(timeZone: string, at: Date): string {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).format(at);
}

/**
 * Epoch ms of local midnight for `YYYY-MM-DD` in `timeZone`, or null when the
 * label is malformed or the zone cannot name that date.
 *
 * Resolved with Intl rather than a tz database on the server. The search is for
 * a FIXED POINT: the instant whose own rendering in the zone is exactly
 * 00:00 on `day`. Each pass reads the guess back, compares it with the target,
 * and shifts by the difference; a pass that agrees returns immediately.
 *
 * The naive version of this — shift once, return — is WRONG and fails by whole
 * hours: the first guess (`day`T00:00Z) renders in Zurich as 02:00 local, the
 * correction lands correctly on 22:00Z the day before, and re-applying the
 * same shift then walks it two hours further back every pass. Converging on the
 * agreement test is what makes the second pass a no-op instead of a new error.
 */
export function zonedMidnight(timeZone: string, day: string): Date | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
	const target = Date.parse(`${day}T00:00:00Z`);
	if (isNaN(target)) return null;
	const fmt = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hour12: false
	});
	let guess = target;
	for (let i = 0; i < 4; i++) {
		const parts = fmt.formatToParts(new Date(guess));
		const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
		// en-CA renders midnight as hour 24 in some ICU versions; %24 normalises it.
		const shown = Date.UTC(
			get('year'),
			get('month') - 1,
			get('day'),
			get('hour') % 24,
			get('minute')
		);
		if (shown === target) return new Date(guess);
		const shifted = guess - (shown - target);
		if (shifted === guess) break; // no progress; give up rather than spin
		guess = shifted;
	}
	return null;
}

/**
 * The window behind a `days` request, shared by /api/pulse and /api/pulse/routine
 * so both cut the same days: `days` LOCAL days ending today, both bounds local
 * midnights (today whole). Neither bound is a "now" instant; passing the "now"
 * instant instead would make the last day partial and drop today from the label
 * walk.
 */
export function pulseWindowBounds(
	timeZone: string,
	days: number,
	now: Date = new Date()
): { from: Date; to: Date; today: string; firstDay: string } {
	const today = isoDate(timeZone, now);
	const firstDay = shiftDay(timeZone, today, -(days - 1));
	return {
		from: zonedMidnight(timeZone, firstDay) ?? new Date(now.getTime() - days * 86_400_000),
		// Upper bound is the END of today, not its start: today's data must be in.
		to:
			zonedMidnight(timeZone, nextLocalDay(timeZone, today)) ??
			new Date(now.getTime() + 86_400_000),
		today,
		firstDay
	};
}

/**
 * The windows every Pulse routine query shares. W = `days` local days ending
 * today (the page's range), B = the 56 days before it. Exact local midnights for
 * the labels behind the instants, so B and the history start land on day
 * boundaries in `timeZone`, not by whole-day arithmetic across a DST change.
 */
export function routineWindows(timeZone: string, days: number, now: Date) {
	const bounds = pulseWindowBounds(timeZone, days, now);
	const zonedDay = (offset: number): Date =>
		zonedMidnight(timeZone, shiftDay(timeZone, bounds.firstDay, offset)) ??
		new Date(bounds.from.getTime() + offset * DAY_MS);
	return {
		/** W: [bounds.from, bounds.to). */
		bounds,
		/** B: [baselineStart, bounds.from). */
		baselineStart: zonedDay(-B_DAYS),
		/** Hour rows reach this far back for the usual range's earlier weeks. */
		historyStart: zonedDay(-HISTORY_DAYS)
	};
}

/** The hour of day (0..23) an instant falls in, in `timeZone`. */
export function localHourFn(timeZone: string): (t: number) => number {
	const fmt = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
	return (t) => Number(fmt.format(new Date(t))) % 24;
}

/**
 * Re-key per-device result rows onto the composite device identity.
 *
 * This is the join that once gave every id-1 device every server's id-1 data:
 * a device_id is unique only WITHIN a server, so `osm:1` and `cf008b929030:1`
 * are different devices sharing the number 1, and matching rows back on the
 * {@link groupByDeviceKey} is the single definition of that identity in the
 * codebase.
 *
 * Lives here rather than inline in the route so a test can exercise the actual
 * function instead of a re-implementation of it.
 */
export function groupByDeviceKey<T extends { serverId: string; deviceId: number }>(
	rows: T[]
): Map<string, T[]> {
	const byKey = new Map<string, T[]>();
	for (const row of rows) {
		// deviceRefKey, not a template literal: the separator is defined there
		// because server_id is alnum and so cannot contain one.
		const key = deviceRefKey(row);
		const list = byKey.get(key) ?? [];
		list.push(row);
		byKey.set(key, list);
	}
	return byKey;
}

/**
 * A device's standing for the pulse default: how long since it last reported,
 * what it did today, and its window total.
 */

/**
 * Recency horizon for the default. Beyond a day a device is not describing the
 * present, so it cannot be the first thing the page shows.
 */
const FRESH_H = 24;

/**
 * A device's standing for the pulse default. The fields are deliberately
 * different quantities — see defaultPulseDevice for why none of them is "total
 * distance", which is the number that looks like importance and is not.
 */
export interface PulseCandidate {
	/** Hours since the device last reported; Infinity when it never has. */
	ageH: number;
	/** Completed days in the window on which it covered ground. */
	daysActive: number;
	/** Completed days in the window, the denominator for consistency. */
	windowDays: number;
	/** Window distance, km. A tiebreak only. */
	km: number;
}

/**
 * Which device the insights hub opens on when the URL names none.
 *
 * NOT the one with the most distance. That was the first rule, and it was wrong
 * twice over: the largest total belonged to a device silent for four days, so
 * the first view was a "no data" dash, AND — the real error — total distance
 * conflates two different things. A long drive and a week of short runs
 * produce the same total, but only one of them is a device you would want to
 * see first. What earns the first view is being CURRENT and CONSISTENT, not
 * having gone furthest.
 *
 * So volume is demoted to a tiebreak, and the ranking leads with the two
 * properties that make the page answerable at all:
 *
 *   0. GATE — only devices that reported within FRESH_H. A stale device cannot
 *      answer "how is today going". If EVERY device is stale this returns null,
 *      and the page takes the one that reported last (startDevice).
 *   1. CONSISTENCY — the fraction of the window's days on which it covered
 *      ground. This is what separates a daily driver from an occasional trip,
 *      and it is scale-free: it does not reward a vehicle for being a bus.
 *   2. RECENCY — how recently it reported.
 *   3. VOLUME — window distance, purely so the order is stable between two
 *      otherwise-identical devices. A device must not swap with another on
 *      every reload.
 *
 * Measured on recorded data this moves the default off a 755 km / 4-of-7-days
 * device and onto a 406 km / 7-of-7-days one.
 */
export function defaultPulseDevice<T extends PulseCandidate>(rows: T[]): T | null {
	const live = rows.filter((r) => r.ageH <= FRESH_H);
	if (live.length === 0) return null;
	// A device whose only row is today has windowDays 0; it sorts last rather
	// than producing a NaN comparison.
	const consistency = (r: PulseCandidate): number =>
		r.windowDays > 0 ? r.daysActive / r.windowDays : -1;
	return [...live].sort(
		(a, b) => consistency(b) - consistency(a) || a.ageH - b.ageH || b.km - a.km
	)[0];
}

/**
 * The day a device opens on. One silent beyond FRESH_H has nothing to show for
 * today, so it opens on its last day with data. `byDay` is oldest first; null
 * when the window holds no day of a silent device.
 */
export function openingDay(
	byDay: readonly { day: string }[],
	today: string | null,
	lastFixMs: number | null,
	nowMs: number
): string | null {
	if (lastFixMs !== null && nowMs - lastFixMs <= FRESH_H * 3_600_000) return today;
	return byDay.at(-1)?.day ?? null;
}

/**
 * Per-device figures for the All devices list: every row the picker offers,
 * with or without movement. `spark` is metres per day label, today included.
 */
export function fleetFigures(
	rows: { key: string; byDay: { day: string; distanceM: number }[] }[],
	days: readonly string[],
	today: string | null,
	selectable: ReadonlySet<string>
): { key: string; spark: number[]; km: number; todayKm: number }[] {
	return rows
		.filter((r) => selectable.has(r.key))
		.map((r) => {
			const by = new Map(r.byDay.map((c) => [c.day, c.distanceM]));
			const spark = days.map((d) => by.get(d) ?? 0);
			return {
				key: r.key,
				spark,
				km: spark.reduce((a, m) => a + m, 0) / 1000,
				todayKm: today ? (by.get(today) ?? 0) / 1000 : 0
			};
		});
}

/**
 * Whether the fleet read (/api/pulse over every device) is wanted now. It feeds
 * the All devices tab, and it picks the default device while none is selected.
 * A load with a device already selected needs neither, so it skips the read
 * until one of those two wants it; once it has landed, it is not read again.
 */
export function fleetLoadWanted(
	device: string | null,
	onFleetTab: boolean,
	fleetLoaded: boolean
): boolean {
	return !fleetLoaded && (device === null || onFleetTab);
}

/** An IANA zone name, or the server's own. A bad name would make Intl throw. */
export function sanitiseZone(raw: string | null): string {
	if (!raw) return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	try {
		new Intl.DateTimeFormat('en-CA', { timeZone: raw });
		return raw;
	} catch {
		return 'UTC';
	}
}
