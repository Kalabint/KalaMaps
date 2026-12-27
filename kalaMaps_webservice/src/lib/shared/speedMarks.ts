/**
 * The speeds drawn across the speed charts (Route analysis, the Drive view) for
 * orientation: one parser for the server setting and a user's own list, and one
 * layout of the lines for the canvas and the SVG chart.
 */

/** The Swiss limits in town, outside and on motorways. */
export const DEFAULT_SPEED_MARKS = [50, 80, 120];
export const SPEED_MARKS_MAX = 5;
export const SPEED_MARK_MIN_KMH = 5;
export const SPEED_MARK_MAX_KMH = 300;

export const SPEED_MARKS_RULE = `At most ${SPEED_MARKS_MAX} whole numbers from ${SPEED_MARK_MIN_KMH} to ${SPEED_MARK_MAX_KMH} (km/h), separated by commas`;

const inRange = (v: unknown) =>
	Number.isInteger(v) && (v as number) >= SPEED_MARK_MIN_KMH && (v as number) <= SPEED_MARK_MAX_KMH;

/** A typed list -> sorted, without doubles; [] for an empty text, null for a list not allowed. */
export function parseSpeedMarks(text: unknown): number[] | null {
	if (typeof text !== 'string') return null;
	const parts = text.split(/[\s,;]+/).filter(Boolean);
	if (!parts.every((p) => /^\d+$/.test(p))) return null;
	const marks = [...new Set(parts.map(Number))].sort((a, b) => a - b);
	return marks.length <= SPEED_MARKS_MAX && marks.every(inRange) ? marks : null;
}

/** Whether a stored list already is what parseSpeedMarks gives. */
export function isSpeedMarks(v: unknown): v is number[] {
	return (
		Array.isArray(v) &&
		v.length <= SPEED_MARKS_MAX &&
		v.every((x, i) => inRange(x) && (i === 0 || x > v[i - 1]))
	);
}

/** How the marks look in both charts: a weak grey line, its number past the right end. */
export const SPEED_MARK_STYLE = {
	line: '--km-chart-guide-25',
	text: '--km-chart-axis-label',
	fontPx: 10,
	/** The line runs this far past the plot, the number starts at `textX`. */
	overshoot: 3,
	textX: 5,
	/** Right margin that holds a three-digit number. */
	margin: 26
} as const;

export interface SpeedMarkLine {
	kmh: number;
	y: number;
	/** false: the number would touch the one above it. */
	numbered: boolean;
}

/**
 * The marks inside a speed axis from `loKmh` to `topKmh`, ascending. Numbers are
 * given out from the top, so the highest of two close marks keeps its own.
 */
export function speedMarkLines(
	marks: readonly number[],
	loKmh: number,
	topKmh: number,
	yOf: (kmh: number) => number
): SpeedMarkLine[] {
	const lines: SpeedMarkLine[] = [];
	let last = -Infinity;
	for (let i = marks.length - 1; i >= 0; i--) {
		const kmh = marks[i];
		if (kmh <= loKmh || kmh >= topKmh) continue;
		const y = Math.round(yOf(kmh)) + 0.5;
		const numbered = y - last >= SPEED_MARK_STYLE.fontPx;
		if (numbered) last = y;
		lines.push({ kmh, y, numbered });
	}
	return lines.reverse();
}
