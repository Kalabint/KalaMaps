/** Times as the share surfaces say them. */

const clock = (ms: number) =>
	new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "17:30", or with the day when it is not today: "3 Mar 17:30". */
export function shareTime(ms: number, now: number = Date.now()): string {
	const d = new Date(ms);
	if (d.toDateString() === new Date(now).toDateString()) return clock(ms);
	return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(ms)}`;
}

/** The end of the next "HH:MM" today, epoch ms; null when it has passed or is none. */
export function laterToday(value: string, now: number = Date.now()): number | null {
	const m = /^(\d{1,2}):(\d{2})$/.exec(value);
	if (!m) return null;
	const d = new Date(now);
	d.setHours(Number(m[1]), Number(m[2]), 0, 0);
	return d.getTime() > now ? d.getTime() : null;
}

/** A link as this browser can open it: a bare path means this server. */
export function shareHref(url: string): string {
	return typeof location === 'undefined' ? url : new URL(url, location.origin).href;
}
