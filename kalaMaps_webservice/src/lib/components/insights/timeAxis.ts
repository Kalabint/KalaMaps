// Clock time along a drive's charts: the round instants of DriveChart's time
// axis, and the row of times under the km ticks of the distance views.

import { scaleTime } from 'd3-scale';
import { clockAt, clockSecAt } from '$lib/utils/dateLabels';
import type { Win } from './chartZoom';

/** The least distance between two time ticks, px: a time with seconds fits. */
export const TIME_TICK_MIN_PX = 64;
/** The room a date takes, px. */
export const DATE_PX = 44;

/**
 * Round local times across [from, to] drawn `width` px wide, hours down to
 * single seconds, no two closer than TIME_TICK_MIN_PX; all with seconds where
 * any of them needs them.
 */
export function timeTicks(
	from: number,
	to: number,
	width: number
): { ms: number; label: string }[] {
	const scale = scaleTime().domain([from, to]).range([0, width]);
	// d3 takes the count as a wish, so ask for fewer until the spacing holds.
	for (let n = Math.floor(width / TIME_TICK_MIN_PX); n > 0; n--) {
		const ticks = scale.ticks(n);
		if (ticks.some((d, i) => i && scale(d) - scale(ticks[i - 1]) < TIME_TICK_MIN_PX)) continue;
		const clock = ticks.some((d) => d.getSeconds()) ? clockSecAt : clockAt;
		return ticks.map((d) => ({ ms: d.getTime(), label: clock(d.getTime()) }));
	}
	return [];
}

const dateAt = (ms: number) =>
	new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * The dates on a drive that touches more than one day, for the window
 * [from, to] drawn `width` px wide: the day the window starts on and each
 * midnight inside it. Empty for a drive within one day.
 */
export function dayMarks(
	drive: Win,
	[from, to]: Win,
	width: number
): { ms: number; label: string }[] {
	if (new Date(drive[0]).toDateString() === new Date(drive[1]).toDateString()) return [];
	const marks = [];
	const day = new Date(from);
	for (day.setHours(24, 0, 0, 0); day.getTime() <= to; day.setHours(24, 0, 0, 0))
		marks.push({ ms: day.getTime(), label: dateAt(day.getTime()) });
	// The window's own day gives way to a midnight close behind its start.
	if (!marks.length || ((marks[0].ms - from) / (to - from)) * width >= DATE_PX)
		marks.unshift({ ms: from, label: dateAt(from) });
	return marks;
}

/**
 * The drive's clock time under each km tick of a canvas chart, in the context's
 * current font and colour, with seconds where ticks lie less than a minute
 * apart in the drive's time; a time that would run into the one before is left
 * out. "km" at the left names the row above, the times taking its title's place.
 */
export function drawTickClocks(
	ctx: CanvasRenderingContext2D,
	kms: number[],
	clockOf: (km: number) => number | null,
	x: (km: number) => number,
	[tickY, clockY]: [number, number],
	width: number
): void {
	const times = kms.map(clockOf);
	const known = times.filter((t) => t !== null);
	const close = known.some((t, i) => i && t - known[i - 1] < 60_000);
	const clock = close ? clockSecAt : clockAt;
	ctx.textBaseline = 'top';
	ctx.textAlign = 'left';
	ctx.fillText('km', 4, tickY);
	ctx.textAlign = 'center';
	let right = -Infinity;
	kms.forEach((km, i) => {
		const ms = times[i];
		if (ms === null) return;
		const text = clock(ms);
		const half = ctx.measureText(text).width / 2;
		const at = Math.max(half, Math.min(width - half, x(km)));
		if (at - half < right + 4) return;
		right = at + half;
		ctx.fillText(text, at, clockY);
	});
}
