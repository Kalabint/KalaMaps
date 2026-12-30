/**
 * Day/clock display formatters for a local YYYY-MM-DD label or an epoch-ms
 * instant. Extracted from the Pulse page (insights/+page.svelte), which had
 * four private copies (clockAt/isoLocal/dayLabel/longDay) — no other stats
 * page needed day labels yet, so this is the first owner, not a refactor of
 * an existing shared module (a date util is extracted once a SECOND page
 * needs it, not before, and not by copying a local helper into a second
 * file; that second page has now arrived).
 *
 * These are pure display helpers with no timezone-conversion logic of their
 * own: the CALLER decides what "today" is (pulseWindow.ts / pulse.ts's
 * zonedMidnight), these just render an already-resolved instant or label.
 */

/** "15:32" in the browser's zone; 24 h whatever its language, as every clock time here. */
export function clockAt(ms: number): string {
	return new Date(ms).toLocaleTimeString(undefined, {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
}

/** clockAt with seconds, for instants less than minutes apart. */
export function clockSecAt(ms: number): string {
	return new Date(ms).toLocaleTimeString(undefined, {
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
}

/** YYYY-MM-DD of a Date, in the BROWSER's local zone (not UTC, not a server zone). */
export function isoLocal(at: Date): string {
	const p = (n: number) => String(n).padStart(2, '0');
	return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/** "today 15:32" / "22 Sep 13:32" — the day matters once it is not today. */
export function whenLabel(ms: number, todayLabel: string | null): string {
	const at = new Date(ms);
	const sameDay = isoLocal(at) === (todayLabel ?? '');
	return sameDay
		? `today ${clockAt(ms)}`
		: `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${clockAt(ms)}`;
}

/** "Mon" / "Tue" — the day chart's x-axis label for a YYYY-MM-DD. Noon avoids
 * any DST-edge midnight ambiguity in the browser's own zone. */
export function dayLabel(day: string): string {
	const d = new Date(`${day}T12:00:00`);
	return d.toLocaleDateString(undefined, { weekday: 'short' });
}

/** "26/09/2026" in the browser's locale: a day label with its year. */
export function fullDate(day: string): string {
	return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric'
	});
}

/** "Saturday 26 September" — the day heading above the hero. */
export function longDay(day: string): string {
	return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
		weekday: 'long',
		day: 'numeric',
		month: 'long'
	});
}
