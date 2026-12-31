/**
 * A review's picture moving: the ways grow day by day, the distance counts up and
 * the calendar fills; the last frame is drawPicture's. A day that is done goes
 * into a layer of its own once, in the picture's four classes. Over the whole
 * record a month stands for a day throughout.
 */
import { longDay, monthWord } from '$lib/utils/dateLabels';
import {
	calendarCell,
	clipWeb,
	countingFigure,
	disc,
	drawPicture,
	drawStill,
	path,
	webLines,
	webRims,
	writeCaption,
	type Ink
} from './draw';
import { layer, type Paint } from './film';
import { onView, type Dot, type PictureModel, type ReviewPicture } from './model';
import { DAYS_MAX, MONTH_KNEE_M, longestDayM, monthsOf } from './calendar';
import { countWaysBy, waysByDay } from './reviewTrack';
import { countUp, dayAt, dayTimeline, GROW_S } from './timeline';
import { dayAfter, daysBetween } from '$lib/shared/review';

/** A day that is done leaves the text colour over this long, seconds of video. */
const FADE_S = 0.3;
const FADE_ALPHA = 0.9;
/** The day being driven, picture px. */
const LINE = 7;
const CASING = 14;
const HEAD = 9;
const HEAD_GROUND = 13;

/** The running date, in place of "in review": the day up to two months, else its month. */
function dateOf(step: string, short: boolean, year: boolean): string {
	if (short) return longDay(step);
	// A step of months is "YYYY-MM".
	return monthWord(step.length === 7 ? `${step}-01` : step, { long: true, year });
}

export function reviewFilm(
	m: PictureModel,
	{ data, ways, starts, bounds, cell }: ReviewPicture & { starts: readonly number[] },
	/** The device's name is the headline. */
	named: boolean,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	map: CanvasImageSource | null
): Paint {
	const span = daysBetween(data.from, dayAfter(data.to)).length;
	const last = data.running && data.today < data.to ? data.today : data.to;
	const months = span > DAYS_MAX ? monthsOf(data.days, data.from, last) : null;
	// The calendar has whole years, the steps begin with the record.
	const lead = months ? Number(data.from.slice(5, 7)) - 1 : 0;
	const run = months?.filter(
		(o) => o.month >= data.from.slice(0, 7) && o.month <= last.slice(0, 7)
	);
	const days = run ? run.map((o) => o.month) : daysBetween(data.from, dayAfter(last));
	const metres = new Map(
		run ? run.map((o) => [o.month, o.m]) : data.days.map(([day, driven]) => [day, driven])
	);
	const steps = run
		? dayTimeline(days, metres, Math.max(1000, ...run.map((o) => o.m)), MONTH_KNEE_M)
		: dayTimeline(days, metres, longestDayM(data.days));
	const driven = steps.reduce((sum, s) => sum + s.m, 0);
	const hero = m.figures[0];

	const at = m.view && onView(m.view, m.width, m.height);
	const own = waysByDay(ways, starts, days);
	const lines = own.map((day) => (at ? day.map((way) => way.map(at)) : []));
	const grown =
		at && bounds
			? countWaysBy(own, cell).map((levels) =>
					levels.map((level) => level.map((way) => way.map(at)))
				)
			: [];
	/** Per day, per way, the length of the step that ends at each point. */
	const lengths = lines.map((day) =>
		day.map((way) =>
			way.map((p, i) => (i ? Math.hypot(p.x - way[i - 1].x, p.y - way[i - 1].y) : 0))
		)
	);
	const totals = lengths.map((day) => day.flat().reduce((a, b) => a + b, 0));

	// The line under the headline keeps its place, which the map's shade goes by.
	const sub = m.captions.find((c) => c.whole)!;
	const still = layer(m);
	const captions = m.captions.map((c) => (c === sub ? { ...c, parts: [''] } : c));
	drawStill(still, { ...m, captions }, ink, family, logo, map);
	const web = layer(m);
	const picture = layer(m);
	drawPicture(picture, m, ink, family, logo, map);

	/** A done day onto the web: its lines, then their rims under all there is, so none is cut. */
	function settle(levels: Dot[][][]): void {
		clipWeb(web, m);
		webLines(web, ink, levels);
		web.globalCompositeOperation = 'destination-over';
		webRims(web, m, ink, levels);
		web.restore();
	}

	/** The first `way` px of a day's ways; returns where they end. */
	function line(ctx: CanvasRenderingContext2D, i: number, way: number, alpha: number): Dot | null {
		let left = way;
		let head: Dot | null = null;
		const pieces: Dot[][] = [];
		for (let k = 0; k < lines[i].length && left > 0; k++) {
			const run = lines[i][k];
			head = run[0];
			const piece = [head];
			for (let j = 1; j < run.length && left > 0; j++) {
				const length = lengths[i][k][j];
				const f = length > left ? left / length : 1;
				const [a, b] = [run[j - 1], run[j]];
				head = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
				piece.push(head);
				left -= length;
			}
			pieces.push(piece);
		}
		if (!head) return null;
		clipWeb(ctx, m);
		ctx.globalAlpha = alpha;
		path(ctx, pieces);
		// The casing is for the day being driven alone: on a fading one it would dim the web.
		if (alpha === 1) {
			ctx.strokeStyle = ink.ground;
			ctx.lineWidth = CASING;
			ctx.stroke();
		}
		ctx.strokeStyle = ink.text;
		ctx.lineWidth = LINE;
		ctx.stroke();
		ctx.restore();
		return head;
	}

	function calendar(ctx: CanvasRenderingContext2D, today: number): void {
		m.calendar?.forEach((d, i) => {
			calendarCell(ctx, i > today + lead ? { ...d, t: undefined } : d, ink);
			if (i !== today + lead) return;
			ctx.strokeStyle = ink.text;
			ctx.lineWidth = 3;
			ctx.stroke();
		});
	}

	const put = (ctx: CanvasRenderingContext2D, from: CanvasRenderingContext2D) =>
		ctx.drawImage(from.canvas, 0, 0, m.width, m.height);

	/** The days already on the web. */
	let settled = 0;
	return (ctx, seconds) => {
		if (seconds >= GROW_S || !steps.length) {
			put(ctx, picture);
			return;
		}
		const { i: today, f } = dayAt(steps, seconds);
		// Asked for an earlier moment: the web starts over.
		if (today < settled) {
			web.clearRect(0, 0, m.width, m.height);
			settled = 0;
		}
		for (; settled < today; settled++) if (grown[settled]) settle(grown[settled]);

		put(ctx, still);
		put(ctx, web);
		ctx.textBaseline = 'alphabetic';
		const step = steps[today];
		writeCaption(
			ctx,
			m,
			{
				...sub,
				parts: [
					dateOf(step.day, span <= 62, named || data.from.slice(0, 4) !== data.to.slice(0, 4))
				]
			},
			ink,
			family
		);
		// Days just done still glow: one in a month, a dozen in a year.
		for (let k = today - 1; k >= 0; k--) {
			const gone = seconds - steps[k].at - steps[k].dur;
			if (gone >= FADE_S) break;
			line(ctx, k, totals[k], FADE_ALPHA * (1 - Math.max(0, gone) / FADE_S));
		}
		const head = line(ctx, today, totals[today] * f, 1);
		calendar(ctx, today);
		if (hero) {
			const share = driven ? (step.before + step.m * f) / driven : 0;
			countingFigure(ctx, m, ink, family, countUp(hero.value, share));
		}
		if (!head) return;
		clipWeb(ctx, m);
		disc(ctx, head, HEAD_GROUND, ink.ground);
		disc(ctx, head, HEAD, ink.text);
		ctx.restore();
	};
}
