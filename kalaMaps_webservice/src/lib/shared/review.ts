/**
 * A review's period and answer, shared by the page, the picture and the server.
 * A period is a month ("2026-12") or a year ("2026"); its days are the viewer's.
 */

import type { Stay } from './stays';

export interface ReviewPeriod {
	kind: 'month' | 'year';
	year: number;
	/** 1..12; 1 for a year. */
	month: number;
}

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

/** The track of a period: per unbroken run lon/lat in 1e-5 degrees, each pair after the first as a step. */
export interface ReviewTrack {
	runs: number[][];
	/** Per run the epoch second of its first fix. */
	starts: number[];
	/** The pruner tier the points were taken from. */
	tier: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function parseReviewPeriod(raw: string | null | undefined): ReviewPeriod | null {
	const m = /^(\d{4})(?:-(\d{2}))?$/.exec(raw ?? '');
	if (!m) return null;
	const year = Number(m[1]);
	const month = m[2] ? Number(m[2]) : 1;
	if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
	return { kind: m[2] ? 'month' : 'year', year, month };
}

export function periodKey(p: ReviewPeriod): string {
	return p.kind === 'year' ? String(p.year) : `${p.year}-${pad(p.month)}`;
}

export function shiftPeriod(p: ReviewPeriod, by: number): ReviewPeriod {
	if (p.kind === 'year') return { ...p, year: p.year + by };
	const n = p.year * 12 + p.month - 1 + by;
	return { kind: 'month', year: Math.floor(n / 12), month: (((n % 12) + 12) % 12) + 1 };
}

/** The first local day of the period and of the one after it. */
export function periodBounds(p: ReviewPeriod): { first: string; next: string } {
	const next = shiftPeriod(p, 1);
	return { first: `${p.year}-${pad(p.month)}-01`, next: `${next.year}-${pad(next.month)}-01` };
}

/** "December 2026" or "2026". */
export function periodTitle(p: ReviewPeriod, locale = 'en-GB'): string {
	if (p.kind === 'year') return String(p.year);
	return new Date(Date.UTC(p.year, p.month - 1, 15)).toLocaleDateString(locale, {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	});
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
