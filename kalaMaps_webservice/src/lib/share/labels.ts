/** Times as the share surfaces say them. */

import { clockAt, shortDate } from '$lib/utils/dateLabels';

/** "17:30", or with the day when it is not today: "03.03. 17:30". */
export function shareTime(ms: number, now: number = Date.now()): string {
	if (new Date(ms).toDateString() === new Date(now).toDateString()) return clockAt(ms);
	return `${shortDate(ms)} ${clockAt(ms)}`;
}

/** The end of the next "HH:MM" today, epoch ms; null when it has passed or is none. */
export function laterToday(value: string, now: number = Date.now()): number | null {
	const m = /^(\d{1,2})[:.]?(\d{2})$/.exec(value);
	if (!m) return null;
	const d = new Date(now);
	if (Number(m[1]) > 23 || Number(m[2]) > 59) return null;
	d.setHours(Number(m[1]), Number(m[2]), 0, 0);
	return d.getTime() > now ? d.getTime() : null;
}

/** A link as this browser can open it: a bare path means this server. */
export function shareHref(url: string): string {
	return typeof location === 'undefined' ? url : new URL(url, location.origin).href;
}
