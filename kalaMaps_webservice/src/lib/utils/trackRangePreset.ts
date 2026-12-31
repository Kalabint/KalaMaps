import { endOfDay, startOfDay, subDays } from 'date-fns';
import { ALL_FROM } from '$lib/components/map/DatePanel.svelte';

const HOUR_MS = 3_600_000;

/** An end this close to now (either side, as cacheableRange rounds it up) is "up to now". */
const isLive = (end: Date, now: Date) => Math.abs(now.getTime() - end.getTime()) < HOUR_MS;
const same = (a: Date, b: Date) => a.getTime() === b.getTime();

export type RangePreset = {
	key: string;
	label: string;
	/** The range a click sets. */
	range: (now: Date) => [Date, Date];
	/** Whether [start, end] is what this preset would give now. */
	matches: (start: Date, end: Date, now: Date) => boolean;
};

const rolling = (key: string, label: string, days: number): RangePreset => ({
	key,
	label,
	range: (now) => [subDays(now, days), now],
	matches: (start, end, now) => isLive(end, now) && same(start, subDays(end, days))
});

/**
 * Today and Yesterday are calendar days: the start must be that midnight and the end
 * that day's last millisecond. Today also takes an end that is "now" (a drive link or a
 * rounded request range), since its day is not over. The rest roll: the end is now,
 * the start a fixed span before it. Compared against `now` at call time, so a range
 * set as Today yesterday matches Yesterday today.
 */
export const PRESETS: RangePreset[] = [
	{
		key: 'today',
		label: 'Today',
		range: (now) => [startOfDay(now), endOfDay(now)],
		matches: (start, end, now) =>
			same(start, startOfDay(now)) && (same(end, endOfDay(now)) || isLive(end, now))
	},
	{
		key: 'yesterday',
		label: 'Yesterday',
		range: (now) => [startOfDay(subDays(now, 1)), endOfDay(subDays(now, 1))],
		matches: (start, end, now) =>
			same(start, startOfDay(subDays(now, 1))) && same(end, endOfDay(subDays(now, 1)))
	},
	rolling('7d', '7 days', 7),
	rolling('30d', 'Month', 30),
	rolling('365d', 'Year', 365),
	{
		key: 'all',
		label: 'All',
		range: (now) => [ALL_FROM, now],
		matches: (start, end, now) => isLive(end, now) && same(start, ALL_FROM)
	}
];

/** The key of the preset whose range [start, end] is, or null for a custom range. */
export function matchPreset(start: Date, end: Date, now: Date = new Date()): string | null {
	return PRESETS.find((p) => p.matches(start, end, now))?.key ?? null;
}
