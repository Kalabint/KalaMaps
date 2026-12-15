import type { DayCell } from './types';

/** The device's rows aligned to the range's day labels; null where a day has no row. */
export function cellsFor(days: string[], byDay: DayCell[]): (DayCell | null)[] {
	const by = new Map(byDay.map((c) => [c.day, c]));
	return days.map((d) => by.get(d) ?? null);
}

export function replayHref(device: string, from: number, to: number): string {
	const p = new URLSearchParams({
		device,
		from: new Date(from).toISOString(),
		to: new Date(to).toISOString()
	});
	return `/trip-replay?${p}`;
}

export const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** The range as a card label ("7 d"), so the tiles name the range they follow. */
export const rangeLabel = (range: number): string => `${range} d`;
