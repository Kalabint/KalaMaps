/** Times as the share surfaces say them. */

import { clockAt, shortDate } from '$lib/utils/dateLabels';

/** "17:30", or with the day when it is not today: "03.03. 17:30". */
export function shareTime(ms: number, now: number = Date.now()): string {
	if (new Date(ms).toDateString() === new Date(now).toDateString()) return clockAt(ms);
	return `${shortDate(ms)} ${clockAt(ms)}`;
}

/**
 * A live link's arrival; `arrivesAt` null = at the place. A minute either side of
 * it is "arriving"; an estimate over for longer says nothing until the next one.
 */
export function arrivalText(arrivesAt: number | null, now: number): string {
	if (arrivesAt === null) return 'arrived';
	const left = arrivesAt - now;
	if (left > 60_000) return `arrives about ${shareTime(arrivesAt, now)}`;
	return left >= -60_000 ? 'arriving' : '';
}

/** How old a position is: "5 min ago", "3 d ago". */
export function ageText(ms: number): string {
	const m = Math.floor(ms / 60_000);
	if (m < 1) return 'just now';
	if (m < 60) return `${m} min ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h} h ago`;
	return `${Math.floor(h / 24)} d ago`;
}

/** Hours and minutes of a typed "17.30", "17:30", "17,30" or "1730"; null when it is none. */
function timeOfDay(value: string): [number, number] | null {
	const m = /^(\d{1,2})[:.,]?(\d{2})$/.exec(value);
	if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
	return [Number(m[1]), Number(m[2])];
}

/** A typed time as Swiss times are written, "17.30"; what is none stays as typed. */
export function dottedTime(value: string): string {
	const at = timeOfDay(value);
	return at ? at.map((n) => String(n).padStart(2, '0')).join('.') : value;
}

/** The end of that time today, epoch ms; null when it has passed or is none. */
export function laterToday(value: string, now: number = Date.now()): number | null {
	const at = timeOfDay(value);
	if (!at) return null;
	const d = new Date(now);
	d.setHours(at[0], at[1], 0, 0);
	return d.getTime() > now ? d.getTime() : null;
}

/** A link as this browser can open it: a bare path means this server. */
export function shareHref(url: string): string {
	return typeof location === 'undefined' ? url : new URL(url, location.origin).href;
}
