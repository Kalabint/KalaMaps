import { fmtKm } from '$lib/utils/pulseCurves';

/** A day's share of the longest day as a Turbo position: clear of the ends, which vanish on a ground. */
export const calendarShade = (t: number) => 0.12 + 0.76 * Math.max(0, Math.min(1, t));

/**
 * Where the scale of days bends: straight below, a logarithm above. Most days are
 * a few kilometres and a few are hundreds, so on a straight scale nearly all of a
 * year's driven days came out the same blue.
 */
const SCALE_KNEE_M = 10_000;

/** The longest of a period's days, the top of its scale: at least 1 km. */
export const longestDayM = (days: readonly (readonly [unknown, number, ...unknown[]])[]) =>
	Math.max(1000, ...days.map((d) => d[1]));

/** Where a day stands on the scale, 0 to 1, the longest day at 1. */
export const dayShare = (metres: number, longestM: number) =>
	Math.log1p(metres / SCALE_KNEE_M) / Math.log1p(longestM / SCALE_KNEE_M);

/** Room a character of the legend takes, and the least room between two numbers, px. */
const CHAR_PX = 6.5;
const GAP_PX = 4;

/** The numbers under a legend bar `barPx` wide, each centred at its share of it. */
export function scaleMarks(longestM: number, barPx: number) {
	const end = { share: 1, text: `${fmtKm(longestM / 1000)} km` };
	const half = (text: string) => (text.length * CHAR_PX) / 2;
	const room = barPx - half(end.text) - GAP_PX;
	const round = [0, 10, 100]
		.map((km) => ({ share: dayShare(km * 1000, longestM), text: String(km) }))
		.filter((m) => m.share < 1 && m.share * barPx + half(m.text) <= room);
	return [...round, end];
}
