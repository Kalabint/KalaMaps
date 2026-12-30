/**
 * Day/clock display formatters for a local YYYY-MM-DD label or an epoch-ms
 * instant. Extracted from the Pulse page (insights/+page.svelte), which had
 * four private copies (clockAt/isoLocal/dayLabel/longDay) — no other stats
 * page needed day labels yet, so this is the first owner, not a refactor of
 * an existing shared module (a date util is extracted once a SECOND page
 * needs it, not before, and not by copying a local helper into a second
 * file; that second page has now arrived).
 *
 * The one form of dates in the app, whatever the browser's language: 18.12.2026,
 * short 18.12., "Fri 18.12.2026", 18.12.2026 04:53:56, clocks of 24 h, words in
 * English. The CALLER decides what "today" is (pulseWindow.ts's zonedMidnight);
 * an instant is read in the browser's zone unless a time zone is given. With no
 * valid instant (a day or a time still to be read) every form is an empty text.
 */

/** An instant: epoch ms or a Date. */
type When = number | Date;

const FIELDS: Intl.DateTimeFormatOptions = {
	weekday: 'short',
	day: '2-digit',
	month: '2-digit',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
	hourCycle: 'h23'
};
const formats = new Map<string, Intl.DateTimeFormat>();

/** A missing or invalid instant: Intl throws on one and reads a missing one as now. */
const none = (at: When) => at == null || Number.isNaN(new Date(at).getTime());

/** `write` over the parts of an instant; '' without one. */
function read(at: When, timeZone: string | undefined, write: (f: Fields) => string): string {
	return none(at) ? '' : write(fields(at, timeZone));
}

type Fields = ReturnType<typeof fields>;

function fields(at: When, timeZone?: string) {
	const key = timeZone ?? '';
	let format = formats.get(key);
	// The browser's zone is read at each call: it can change while the page is open.
	if (!format || !timeZone) {
		format = new Intl.DateTimeFormat('en-GB', { ...FIELDS, timeZone });
		formats.set(key, format);
	}
	const parts = format.formatToParts(at);
	const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
	return {
		weekday: get('weekday'),
		day: get('day'),
		month: get('month'),
		year: get('year'),
		hour: get('hour'),
		minute: get('minute'),
		second: get('second')
	};
}

/** "18.12.2026" */
export function dateText(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${f.day}.${f.month}.${f.year}`);
}

/** "18.12." */
export function shortDate(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${f.day}.${f.month}.`);
}

/** "Fri 18.12.2026" */
export function weekdayDate(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${f.weekday} ${dateText(at, timeZone)}`);
}

/** "Fri 18.12." */
export function shortWeekdayDate(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${f.weekday} ${shortDate(at, timeZone)}`);
}

/** "04:53" in a named zone; clockAt is the browser's own. */
export function zoneClock(at: When, timeZone: string): string {
	return read(at, timeZone, (f) => `${f.hour}:${f.minute}`);
}

/** "18.12.2026 04:53", for instants entered to the minute. */
export function minuteStamp(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${dateText(at, timeZone)} ${f.hour}:${f.minute}`);
}

/** "18.12.2026 04:53:56" */
export function stamp(at: When, timeZone?: string): string {
	return read(at, timeZone, (f) => `${minuteStamp(at, timeZone)}:${f.second}`);
}

/** "15:32" in the browser's zone; 24 h whatever its language, as every clock time here. */
export function clockAt(ms: number): string {
	if (none(ms)) return '';
	return new Date(ms).toLocaleTimeString(undefined, {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
}

/** clockAt with seconds, for instants less than minutes apart. */
export function clockSecAt(ms: number): string {
	if (none(ms)) return '';
	return new Date(ms).toLocaleTimeString(undefined, {
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
}

/** YYYY-MM-DD of a Date, in the BROWSER's local zone (not UTC, not a server zone). */
export function isoLocal(at: Date): string {
	if (none(at)) return '';
	const p = (n: number) => String(n).padStart(2, '0');
	return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/** "today 15:32" / "22.09. 13:32": the day matters once it is not today. */
export function whenLabel(ms: number, todayLabel: string | null): string {
	if (none(ms)) return '';
	const sameDay = isoLocal(new Date(ms)) === (todayLabel ?? '');
	return `${sameDay ? 'today' : shortDate(ms)} ${clockAt(ms)}`;
}

/** A YYYY-MM-DD as an instant. Noon avoids any DST-edge midnight ambiguity. */
const noon = (day: string) => new Date(`${day}T12:00:00`);

/** "Mon" / "Tue": the day chart's x-axis label for a YYYY-MM-DD. */
export function dayLabel(day: string): string {
	return read(noon(day), undefined, (f) => f.weekday);
}

/** "26.09.2026": a day label with its year. */
export function fullDate(day: string): string {
	return dateText(noon(day));
}

/** "26.09.": a tick of a day axis. */
export function shortDay(day: string): string {
	return shortDate(noon(day));
}

/** "Sat 26.09.2026": the day heading above the hero. */
export function longDay(day: string): string {
	return weekdayDate(noon(day));
}

/** "December", "Dec 2026": a month where a period is named, from any of its days. */
export function monthWord(day: string, opts: { long?: boolean; year?: boolean } = {}): string {
	if (none(noon(day))) return '';
	return noon(day).toLocaleDateString('en-GB', {
		month: opts.long ? 'long' : 'short',
		...(opts.year && { year: 'numeric' })
	});
}
