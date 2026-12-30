/**
 * The alarms of one drive (hardBraking, hardCornering, …): whatever names the
 * tracker sends, taken from the stored fixes and from the value notes of the
 * fixes the pruner dropped.
 */
import { droveOn } from './trips';

export interface DriveAlarm {
	/** Epoch ms. */
	t: number;
	/** The tracker's own name, one per entry. */
	alarm: string;
	kmh: number | null;
	lat: number | null;
	lon: number | null;
	/** From a value note: speed and place are those of the line between the stored fixes. */
	noted?: true;
}

export interface AlarmFix {
	t: number;
	/** As stored: names joined by commas; null on a fix without one. */
	alarm: string | null;
	kmh: number | null;
	lat: number | null;
	lon: number | null;
}

export interface AlarmNote {
	t: number;
	alarm: string;
}

const names = (alarm: string | null) =>
	(alarm ?? '')
		.split(',')
		.map((a) => a.trim())
		.filter(Boolean);

/** `a` to `b` at the share `f`; null where one end is unknown. */
const between = (a: number | null, b: number | null, f: number) =>
	a === null || b === null ? null : a + (b - a) * f;

/**
 * Each alarm once: successive fixes that carry the same name are one, at the
 * first of them. A note is a fix of its own that carries only its alarm; its
 * speed and place are read between the fixes around it, and are unknown where
 * those lie a silence apart. `fixes` and `notes` ascend in time.
 */
export function driveAlarms(fixes: AlarmFix[], notes: AlarmNote[]): DriveAlarm[] {
	type Instant = { t: number; names: string[]; fix: AlarmFix | null };
	const instants: Instant[] = [];
	const at = new Map<number, Instant>();
	const add = (t: number, alarm: string | null, fix: AlarmFix | null) => {
		let i = at.get(t);
		if (!i) {
			at.set(t, (i = { t, names: [], fix }));
			instants.push(i);
		}
		i.fix ??= fix;
		for (const n of names(alarm)) if (!i.names.includes(n)) i.names.push(n);
	};
	for (const f of fixes) add(f.t, f.alarm, f);
	for (const n of notes) add(n.t, n.alarm, null);
	instants.sort((a, b) => a.t - b.t);

	/** The nearest instant with a fix after each one. */
	const next: (AlarmFix | null)[] = [];
	let after: AlarmFix | null = null;
	for (let i = instants.length - 1; i >= 0; i--) {
		next[i] = after;
		after = instants[i].fix ?? after;
	}

	const out: DriveAlarm[] = [];
	let before: AlarmFix | null = null;
	let held: string[] = [];
	let last = -Infinity;
	instants.forEach((i, n) => {
		if (!droveOn((i.t - last) / 1000)) held = [];
		for (const alarm of i.names) {
			if (held.includes(alarm)) continue;
			if (i.fix) {
				const { kmh, lat, lon } = i.fix;
				out.push({ t: i.t, alarm, kmh, lat, lon });
				continue;
			}
			const a = before;
			const b = next[n];
			const joined = a && b && droveOn((b.t - a.t) / 1000);
			const f = joined ? (i.t - a.t) / (b.t - a.t) : 0;
			const kmh = joined ? between(a.kmh, b.kmh, f) : null;
			out.push({
				t: i.t,
				alarm,
				kmh: kmh === null ? null : Math.round(kmh * 10) / 10,
				lat: joined ? between(a.lat, b.lat, f) : null,
				lon: joined ? between(a.lon, b.lon, f) : null,
				noted: true
			});
		}
		held = i.names;
		last = i.t;
		before = i.fix ?? before;
	});
	return out;
}

/** The names among `alarms` with how often each comes, in the order first heard. */
export function alarmCounts(alarms: DriveAlarm[]): [alarm: string, count: number][] {
	const counts = new Map<string, number>();
	for (const a of alarms) counts.set(a.alarm, (counts.get(a.alarm) ?? 0) + 1);
	return [...counts];
}

/** The next `alarm` after the instant `after`, the first one again past the last. */
export function nextAlarm(
	alarms: DriveAlarm[],
	alarm: string,
	after: number | null
): DriveAlarm | null {
	const of = alarms.filter((a) => a.alarm === alarm);
	return of.find((a) => after !== null && a.t > after) ?? of[0] ?? null;
}
