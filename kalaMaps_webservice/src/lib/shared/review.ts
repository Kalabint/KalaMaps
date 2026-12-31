/**
 * A review's period and answer, shared by the page, the picture and the server.
 * A period is the viewer's first and last local day; a calendar month, a year and
 * the whole record are ranges that are recognised, for the title and the arrows.
 */

import type { Stay } from './stays';
import { fullDate, shortDay } from '$lib/utils/dateLabels';

export interface ReviewPeriod {
	first: string;
	last: string;
}

/** The first day of the app's "All" preset (DatePanel's ALL_FROM). */
const ALL_FIRST = '2010-01-01';

export interface ReviewDrive {
	startedAt: number;
	endedAt: number;
	distanceM: number;
}

export interface ReviewFigures {
	distanceM: number;
	drives: number;
	/** Sum of the drives' durations. */
	drivingS: number;
	daysDriven: number;
	longest: ReviewDrive | null;
	/** From the usual place; null without one or without a track. */
	farthestM: number | null;
	/** Cells first visited in the period; null when there is nothing before it to be new against. */
	newCells: number | null;
	busiest: { day: string; distanceM: number; drives: number; first: ReviewDrive } | null;
}

export interface ReviewHours {
	/** Days of this kind the period has so far. */
	days: number;
	/** Seconds moving in each local hour, all those days together. */
	s: number[];
}

export interface ReviewData {
	period: string;
	tz: string;
	/** First and last local day of the period. */
	from: string;
	to: string;
	today: string;
	running: boolean;
	/** The period holds the whole record: `from` is then its first day. */
	whole: boolean;
	/** The device's first day on record; null without any. */
	since: string | null;
	figures: ReviewFigures;
	/** The period before; null unless the records cover it whole. */
	before: (ReviewFigures & { period: string; days: number }) | null;
	/** Every day with data: [day, metres driven, first drive of the day or null]. */
	days: [string, number, ReviewDrive | null][];
	hours: { weekday: ReviewHours; weekend: ReviewHours };
	/** Where drives start and end most often, [lon, lat]; null without drives. */
	usualPlace: [number, number] | null;
	/** Where the device stood between drives, oldest first (stays.ts). */
	stays: Stay[];
}

const DAY_MS = 86_400_000;
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) =>
	new Date(at(day) + n * DAY_MS).toISOString().slice(0, 10);

/** The month `month` (1..12, past either end it runs into the next year). */
export function monthPeriod(year: number, month: number): ReviewPeriod {
	const day = (m: number, d: number) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
	return { first: day(month - 1, 1), last: day(month, 0) };
}

export const yearPeriod = (year: number): ReviewPeriod => ({
	first: `${year}-01-01`,
	last: `${year}-12-31`
});

/**
 * A `period=` as the app writes a range, `start/end` as ISO instants, or as two
 * days; `dayOf` says which day an instant falls on for the viewer.
 */
export function parseReviewPeriod(
	raw: string | null | undefined,
	dayOf: (ms: number) => string
): ReviewPeriod | null {
	const parts = (raw ?? '').split('/');
	if (parts.length !== 2) return null;
	const [first, last] = parts.map((part) => {
		if (/^\d{4}-\d{2}-\d{2}$/.test(part)) {
			const ms = at(part);
			return Number.isNaN(ms) || addDays(part, 0) !== part ? null : part;
		}
		const ms = Date.parse(part);
		return Number.isNaN(ms) ? null : dayOf(ms);
	});
	if (!first || !last || first > last || first < '2000' || last > '2101') return null;
	return { first, last };
}

export const periodKey = (p: ReviewPeriod): string => `${p.first}/${p.last}`;

export function kindOf({ first, last }: ReviewPeriod): 'month' | 'year' | 'days' {
	const [year, month] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))];
	const same = (p: ReviewPeriod) => p.first === first && p.last === last;
	if (same(monthPeriod(year, month))) return 'month';
	return same(yearPeriod(year)) ? 'year' : 'days';
}

/** The range of the same kind `by` steps on: a month, a year, else its own length. */
export function shiftPeriod(p: ReviewPeriod, by: number): ReviewPeriod {
	const [year, month] = [Number(p.first.slice(0, 4)), Number(p.first.slice(5, 7))];
	const kind = kindOf(p);
	if (kind === 'month') return monthPeriod(year, month + by);
	if (kind === 'year') return yearPeriod(year + by);
	const length = (at(p.last) - at(p.first)) / DAY_MS + 1;
	return { first: addDays(p.first, by * length), last: addDays(p.last, by * length) };
}

/** Whether the period holds all there is: from the first day on record, or before, to today. */
export const isWhole = (p: ReviewPeriod, since: string | null, today: string): boolean =>
	p.first === ALL_FIRST || (!!since && p.first <= since && p.last >= today);

const monthName = (day: string, month: 'long' | 'short', year?: 'numeric') =>
	new Date(`${day.slice(0, 7)}-15T00:00:00Z`).toLocaleDateString('en-GB', {
		month,
		year,
		timeZone: 'UTC'
	});

/**
 * "December 2026", "2026", "24.12. to 30.12.2026". The whole record is named by
 * its span, "2017 to 2026" or within one year its months; "All" while the span
 * is not known.
 */
export function periodTitle(
	p: ReviewPeriod,
	record?: { since: string | null; today: string }
): string {
	const kind = kindOf(p);
	if (kind === 'year') return p.first.slice(0, 4);
	if (kind === 'month') return monthName(p.first, 'long', 'numeric');
	if (record?.since && isWhole(p, record.since, record.today)) {
		const [first, last] = [record.since, record.today];
		if (first.slice(0, 4) !== last.slice(0, 4))
			return `${first.slice(0, 4)} to ${last.slice(0, 4)}`;
		if (first.slice(0, 7) === last.slice(0, 7)) return monthName(first, 'long', 'numeric');
		return `${monthName(first, 'short')} to ${monthName(last, 'short', 'numeric')}`;
	}
	if (p.first === ALL_FIRST) return 'All';
	if (p.first === p.last) return fullDate(p.first);
	const sameYear = p.first.slice(0, 4) === p.last.slice(0, 4);
	return `${(sameYear ? shortDay : fullDate)(p.first)} to ${fullDate(p.last)}`;
}

export const dayAfter = (day: string) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The days from `first` up to, not with, `next`. */
export function daysBetween(first: string, next: string): string[] {
	const out: string[] = [];
	for (
		let t = Date.parse(`${first}T00:00:00Z`);
		t < Date.parse(`${next}T00:00:00Z`);
		t += 86_400_000
	)
		out.push(new Date(t).toISOString().slice(0, 10));
	return out;
}

/** 0 for Monday .. 6 for Sunday. */
export function weekday(day: string): number {
	return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}
