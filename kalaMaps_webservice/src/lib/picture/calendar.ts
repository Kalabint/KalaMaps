import { fmtKm } from '$lib/utils/pulseCurves';

/** A day's share of the longest day as a Turbo position: clear of the ends, which vanish on a ground. */
export const calendarShade = (t: number) => 0.12 + 0.76 * Math.max(0, Math.min(1, t));

/**
 * Where the scale of days bends: straight below, a logarithm above. Most days are
 * a few kilometres and a few are hundreds, so on a straight scale nearly all of a
 * year's driven days came out the same blue.
 */
const SCALE_KNEE_M = 10_000;
/** The same for months, whose sums are hundreds to thousands of kilometres. */
export const MONTH_KNEE_M = 100_000;

/** The longest of a period's days, the top of its scale: at least 1 km. */
export const longestDayM = (days: readonly (readonly [unknown, number, ...unknown[]])[]) =>
	Math.max(1000, ...days.map((d) => d[1]));

/** Where a day stands on the scale, 0 to 1, the longest day at 1. A month takes its own knee. */
export const dayShare = (metres: number, longestM: number, knee = SCALE_KNEE_M) =>
	Math.log1p(metres / knee) / Math.log1p(longestM / knee);

/** Room a character of the legend takes, and the least room between two numbers, px. */
const CHAR_PX = 6.5;
const GAP_PX = 4;

/** The numbers under a legend bar `barPx` wide, each centred at its share of it. */
export function scaleMarks(longestM: number, barPx: number, knee = SCALE_KNEE_M) {
	const end = { share: 1, text: `${fmtKm(longestM / 1000)} km` };
	const half = (text: string) => (text.length * CHAR_PX) / 2;
	const room = barPx - half(end.text) - GAP_PX;
	const round = [0, knee / 1000, knee / 100]
		.map((km) => ({ share: dayShare(km * 1000, longestM, knee), text: String(km) }))
		.filter((m) => m.share < 1 && m.share * barPx + half(m.text) <= room);
	return [...round, end];
}

/** A period of more days than this shows months: a year of days still fits as weeks. */
export const DAYS_MAX = 371;

export interface MonthSum {
	/** "YYYY-MM" */
	month: string;
	/** Metres of its days. */
	m: number;
	/** A day of it is on record; one has a drive. */
	rec: boolean;
	drove: boolean;
}

/** Every month of the years from that of the day `from` to that of `to`, with its days summed. */
export function monthsOf(
	days: readonly (readonly [string, number, unknown])[],
	from: string,
	to: string
): MonthSum[] {
	const out: MonthSum[] = [];
	for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++)
		for (let month = 1; month <= 12; month++)
			out.push({
				month: `${year}-${String(month).padStart(2, '0')}`,
				m: 0,
				rec: false,
				drove: false
			});
	const at = new Map(out.map((o) => [o.month, o]));
	for (const [day, m, first] of days) {
		const sum = at.get(day.slice(0, 7));
		if (!sum) continue;
		sum.m += m;
		sum.rec = true;
		sum.drove ||= !!first;
	}
	return out;
}
