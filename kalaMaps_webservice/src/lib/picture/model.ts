/**
 * The drive picture as drawing data: what goes where, in output pixels. Track,
 * totals and choices in; draw.ts paints the result and adds nothing of its own.
 */
import { clockAt, dateText, fullDate, shortDate, weekdayDate } from '$lib/utils/dateLabels';
import { knownHeights } from '$lib/shared/height';
import { fmtDistance, fmtDuration } from '$lib/utils/route_eta.js';
import { fmtKm } from '$lib/utils/pulseCurves';
import { topSpeed } from '$lib/utils/driveSummary';
import { dayAfter, daysBetween, periodTitle, parseReviewPeriod, weekday } from '$lib/shared/review';
import type { ReviewData } from '$lib/shared/review';
import { pictureEnds, splitRuns, thin, type PicturePoint, type WayPoint } from './track';
import { MONTH_KNEE_M, dayShare, longestDayM, monthsOf } from './calendar';
import { countWays, type Bounds, type Way } from './reviewTrack';

export type PictureFormat = 'story' | 'square' | 'sticker';
export type PictureGround = 'night' | 'day';

/** A drive can also be sent as a video or as a GPX file. */
export type PictureKind = 'picture' | 'video' | 'gpx';

export interface PictureChoices {
	format: PictureFormat;
	ground: PictureGround;
	/** What the maker adds to the picture. */
	deviceName: boolean;
	placeNames: boolean;
	coordinates: boolean;
	/** The map behind the line; without it a sticker is transparent. */
	map: boolean;
	/** What the GPX file carries besides the positions and the device name. */
	times: boolean;
	speed: boolean;
	height: boolean;
	other: boolean;
}

/** The map's pixels to one of its own units: labels and roads at twice their screen size. */
export const MAP_RATIO = 2;

/** The map camera (MapLibre, 512 px tiles) under which the line lies on its road. */
export interface MapView {
	lat: number;
	lng: number;
	zoom: number;
}

/** The names a switched-on line needs; null while unknown, and the line is left out. */
export interface PictureNames {
	device?: string | null;
	/** At the ends of the drawn line (pictureEnds). */
	places?: readonly [string, string] | null;
}

/** A line of text made of parts; draw.ts cuts the longest until it fits `room`. */
export interface Caption extends Spot {
	parts: string[];
	join: string;
	room: number;
	/** In the text colour and heavier, not muted. */
	strong: boolean;
	/** The headline: shrunk to fit its room, never cut. */
	headline?: boolean;
	/** Shrunk likewise: a line whose end matters, as the drive's end time does. */
	whole?: boolean;
}

/** The server's totals (queryTripStats); the picture measures none itself. */
export interface PictureStats {
	distanceKm: number;
	movingS: number;
	avgMovingKmh: number;
	maxKmh: number;
}

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** A text's anchor: `y` is the baseline, `size` the font size. */
export interface Spot {
	x: number;
	y: number;
	size: number;
	align: 'left' | 'center' | 'right';
}

export interface Figure extends Spot {
	value: string;
	unit: string;
	label: string;
	/** The one large figure. */
	hero: boolean;
}

export interface Dot {
	x: number;
	y: number;
}

export interface LinePoint extends Dot {
	kmh: number;
	/** Metres driven up to here: how far a video's line has grown. */
	way?: number;
}

export interface Ribbon extends Box {
	/** Speed over the way, one list per unbroken run; y runs from 0 km/h at the foot. */
	speed: LinePoint[][];
	/** The height profile behind it; empty when the fixes carry no usable altitude. */
	height: Dot[][];
}

export interface PictureModel {
	format: PictureFormat;
	ground: PictureGround;
	width: number;
	height: number;
	lineWidth: number;
	runs: LinePoint[][];
	start: Dot | null;
	end: Dot | null;
	stops: (Dot & { way?: number })[];
	ribbon: Ribbon | null;
	/** Date, time and the lines the switches add. */
	captions: Caption[];
	figures: Figure[];
	mark: Spot;
	/** A sticker without the map: nothing under it, to lie on a photo. */
	bare: boolean;
	/** null for a picture without a line. */
	view: MapView | null;
	/** Where the credit goes: the data's, and the map's where one is shown. */
	credit: Spot;
	/** A review's ways by how often they were driven, once to most (countWays). */
	web?: Dot[][][];
	/**
	 * A review's days, or the months of the whole record; `t` is the share of the
	 * longest, null on record without a drive, absent without data.
	 */
	calendar?: (Box & { t?: number | null })[];
	/** Where the web may be drawn: it reaches past the area it is fitted to. */
	clip?: Box;
}

type Value = Pick<Figure, 'value' | 'unit' | 'label'>;

/** The figures there are, distance first; a missing one is left out, never shown as 0. */
export function figuresOf(stats: PictureStats | null): Value[] {
	if (!stats) return [];
	const out: Value[] = [];
	if (stats.distanceKm > 0) {
		const [value, unit] = fmtDistance(stats.distanceKm * 1000).split(' ');
		out.push({ value, unit, label: 'Distance' });
	}
	if (stats.movingS >= 30)
		out.push({ value: fmtDuration(stats.movingS), unit: '', label: 'Moving time' });
	if (stats.movingS >= 30 && stats.avgMovingKmh > 0)
		out.push({ value: String(Math.round(stats.avgMovingKmh)), unit: 'km/h', label: 'Average' });
	const top = topSpeed(stats.maxKmh, stats.avgMovingKmh);
	if (top !== null && top > 0)
		out.push({ value: String(Math.round(top)), unit: 'km/h', label: 'Top speed' });
	return out;
}

/** Web mercator on a unit world, y down. */
export function mercator(lat: number, lng: number): Dot {
	const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
	return { x: (lng + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

/** mercator() undone. */
function unmercator({ x, y }: Dot): { lat: number; lng: number } {
	return {
		lat: (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI,
		lng: x * 360 - 180
	};
}

/** A view's camera undone: where [lon, lat] lies on a picture of this size. */
export function onView(
	view: MapView,
	width: number,
	height: number
): (at: readonly [number, number]) => Dot {
	const centre = mercator(view.lat, view.lng);
	const k = 512 * MAP_RATIO * 2 ** view.zoom;
	return ([lng, lat]) => {
		const p = mercator(lat, lng);
		return { x: width / 2 + (p.x - centre.x) * k, y: height / 2 + (p.y - centre.y) * k };
	};
}

/** A box narrower than this on the ground would blow position noise up into a drive. */
const MIN_SPAN_M = 120;
const EARTH_M = 40_075_016;
/** A stand at least this long gets its mark. */
const STOP_S = 120;

interface Plane {
	runs: (WayPoint & Dot)[][];
	/** Width over height of the track's bounds. */
	aspect: number;
	bounds: { x0: number; x1: number; y0: number; y1: number };
	/** MIN_SPAN_M in world units at the track's latitude. */
	minSpan: number;
}

function project(runs: WayPoint[][]): Plane {
	let x0 = Infinity;
	let x1 = -Infinity;
	let y0 = Infinity;
	let y1 = -Infinity;
	let lat = 0;
	// Longitudes are taken next to the first one, so a drive over the date line stays whole.
	const ref = runs[0]?.[0].lng ?? 0;
	const out = runs.map((run) =>
		run.map((p) => {
			const lng = p.lng - 360 * Math.round((p.lng - ref) / 360);
			const m = mercator(p.lat, lng);
			x0 = Math.min(x0, m.x);
			x1 = Math.max(x1, m.x);
			y0 = Math.min(y0, m.y);
			y1 = Math.max(y1, m.y);
			lat = p.lat;
			return { ...p, x: m.x, y: m.y };
		})
	);
	const minSpan = MIN_SPAN_M / (EARTH_M * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
	const aspect = Math.max(x1 - x0, minSpan) / Math.max(y1 - y0, minSpan);
	return { runs: out, aspect, bounds: { x0, x1, y0, y1 }, minSpan };
}

/** The track centred in `box`, as large as it goes, in true proportions. */
function fit(plane: Plane, box: Box) {
	const { x0, x1, y0, y1 } = plane.bounds;
	const k = Math.min(
		box.w / Math.max(x1 - x0, plane.minSpan),
		box.h / Math.max(y1 - y0, plane.minSpan)
	);
	const at = (p: Dot): Dot => ({
		x: box.x + box.w / 2 + (p.x - (x0 + x1) / 2) * k,
		y: box.y + box.h / 2 + (p.y - (y0 + y1) / 2) * k
	});
	/** The camera of a whole picture of this size, in the same projection. */
	const view = (width: number, height: number): MapView => ({
		...unmercator({
			x: (x0 + x1) / 2 + (width / 2 - box.x - box.w / 2) / k,
			y: (y0 + y1) / 2 + (height / 2 - box.y - box.h / 2) / k
		}),
		zoom: Math.log2(k / (512 * MAP_RATIO))
	});
	return { at, view };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** More stands than this are clutter: the colours and the ribbon carry them. */
const MAX_STOPS = 8;

/** Where the drive stood for a while, start and end apart; none when there are many. */
function stopsOf<T extends WayPoint>(runs: T[][]): T[] {
	const out: T[] = [];
	for (const run of runs) {
		let since = -1;
		for (let i = 0; i <= run.length; i++) {
			const standing = i < run.length && run[i].speed < 3;
			if (standing && since < 0) since = i;
			if (standing || since < 0) continue;
			// A stand at the run's edge is the start or end, which has its own mark.
			if (since > 0 && i < run.length && run[i].ts - run[since].ts >= STOP_S * 1000)
				out.push(run[since]);
			since = -1;
		}
	}
	return out.length > MAX_STOPS ? [] : out;
}

/**
 * Each point's speed as the mean over `radius` px of line either side. Coloured
 * step by step, noisy speeds show the round caps as beads.
 */
function smooth<T extends LinePoint>(run: T[], radius: number): T[] {
	const at = [0];
	for (let i = 1; i < run.length; i++)
		at.push(at[i - 1] + Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y));
	let lo = 0;
	let hi = 0;
	return run.map((p, i) => {
		while (at[i] - at[lo] > radius) lo++;
		while (hi < run.length - 1 && at[hi + 1] - at[i] <= radius) hi++;
		let sum = 0;
		let len = 0;
		for (let k = lo; k < hi; k++) {
			const d = at[k + 1] - at[k];
			sum += ((run[k].kmh + run[k + 1].kmh) / 2) * d;
			len += d;
		}
		return { ...p, kmh: len > 0 ? sum / len : p.kmh };
	});
}

/** Height differences under this are drawn small, so a flat drive does not look alpine. */
const MIN_RELIEF_M = 150;
/** A drive flatter than this shows no profile: it would be a bar under the ribbon. */
const FLAT_M = 20;

/** The ribbon's grain, px: finer, a long day of stopping and starting is a barcode. */
const BIN_PX = 4;

/** A run's mean speed over the way in stretches of `binM`, at each stretch's middle. */
function meanSpeeds(run: WayPoint[], way0: number, binM: number) {
	const bins = new Map<number, { sum: number; len: number; way: number }>();
	for (let i = 1; i < run.length; i++) {
		const a = run[i - 1];
		const b = run[i];
		const kmh = (a.speed + b.speed) / 2;
		for (let from = a.way; from < b.way; ) {
			const n = Math.floor((from - way0) / binM + 1e-9);
			const to = Math.min(b.way, way0 + (n + 1) * binM);
			const bin = bins.get(n) ?? { sum: 0, len: 0, way: 0 };
			bin.sum += kmh * (to - from);
			bin.way += ((from + to) / 2) * (to - from);
			bin.len += to - from;
			bins.set(n, bin);
			if (to <= from) break;
			from = to;
		}
	}
	const mid = [...bins.values()].map((b) => ({ way: b.way / b.len, kmh: b.sum / b.len }));
	if (!mid.length) return [];
	// Out to the run's own ends, so the ribbon spans what the line does.
	return [
		{ way: run[0].way, kmh: mid[0].kmh },
		...mid,
		{ way: run[run.length - 1].way, kmh: mid[mid.length - 1].kmh }
	];
}

function ribbonOf(runs: WayPoint[][], stops: WayPoint[], box: Box): Ribbon | null {
	const all = runs.flat();
	if (all.length < 2) return null;
	const way0 = all[0].way;
	const span = all[all.length - 1].way - way0;
	if (span <= 0 || !all.some((p) => p.speed > 0)) return null;
	const x = (way: number) => box.x + ((way - way0) / span) * box.w;
	const binM = (span * BIN_PX) / box.w;
	const means = runs.map((run) => {
		const own = stops.filter((s) => s.way > run[0].way && s.way < run[run.length - 1].way);
		return [...meanSpeeds(run, way0, binM), ...own.map((s) => ({ way: s.way, kmh: 0 }))].sort(
			(a, b) => a.way - b.way
		);
	});
	const ceil = means.flat().reduce((m, p) => Math.max(m, p.kmh), 30);
	const speed = means.map((run) =>
		run.map((p) => ({ x: x(p.way), y: box.y + box.h * (1 - p.kmh / ceil), kmh: p.kmh }))
	);
	const known = knownHeights(all.map((p) => p.alt ?? null));
	const heightAt = new Map(all.map((p, i) => [p, known[i]]));
	const alts = known.filter((a) => a !== null);
	let height: Dot[][] = [];
	const lo = alts.reduce((m, a) => Math.min(m, a), Infinity);
	const hi = alts.reduce((m, a) => Math.max(m, a), -Infinity);
	if (alts.length > all.length / 2 && hi - lo >= FLAT_M) {
		const range = Math.max(hi - lo, MIN_RELIEF_M);
		height = runs.map((run) =>
			thin(
				run.flatMap((p) => {
					const alt = heightAt.get(p) ?? null;
					if (alt === null) return [];
					// Under the speed line for the most part, so the two read apart.
					const y = box.y + box.h * (1 - 0.1 - ((alt - lo) / range) * 0.55);
					return [{ x: x(p.way), y, kmh: alt }];
				}),
				2
			)
		);
	}
	return { ...box, speed, height };
}

interface Layout {
	height: number;
	track: Box;
	ribbon: Box | null;
	captions: Caption[];
	figures: Spot[];
	mark: Spot;
}

/** What the head says; null or empty lines are not laid out. */
interface Words {
	/** The device's name where it is shown, else the day or the period. */
	title: string;
	sub: string;
	named: boolean;
	places: string[] | null;
	coords: string[] | null;
}

const caption = (
	at: Spot,
	parts: string[],
	room: number,
	strong = false,
	join = ' · '
): Caption => ({ ...at, parts, room, strong, join });

/**
 * The place and coordinate lines under the date, at (x, y) on: each takes its
 * own height, so the layout asks for `used` and moves what follows.
 */
function routeLines(
	words: Words,
	x: number,
	y: number,
	align: Spot['align'],
	room: number,
	heavy = false
) {
	const out: Caption[] = [];
	let used = 0;
	if (words.places) {
		used += 64;
		const [from, to] = words.places;
		// No canvas here to measure with: a bold glyph is about 0.55 of its size.
		if (to !== undefined && from.length + to.length + 3 > room / (48 * 0.55)) {
			out.push(caption(spot(x, y + used, 48, align), [from], room, true));
			used += 58;
			out.push(caption(spot(x, y + used, 48, align), [`→ ${to}`], room, true));
		} else out.push(caption(spot(x, y + used, 48, align), words.places, room, true, ' → '));
	}
	if (words.coords) {
		used += 46;
		out.push(caption(spot(x, y + used, 32, align), words.coords, room, heavy, '  →  '));
	}
	return { out, used };
}

const spot = (x: number, y: number, size: number, align: Spot['align'] = 'left'): Spot => ({
	x,
	y,
	size,
	align
});

/** A name too long for one line, broken at the space nearest its middle. */
function halves(name: string, room: number, size: number): string[] {
	const spaces = [...name.matchAll(/ /g)].map((m) => m.index);
	if (name.length * size * 0.55 <= room || !spaces.length) return [name];
	const at = spaces.reduce((a, b) =>
		Math.abs(b - name.length / 2) < Math.abs(a - name.length / 2) ? b : a
	);
	return [name.slice(0, at), name.slice(at + 1)];
}

/** The head from `top` down: title, the line under it, places and coordinates. */
function head(
	words: Words,
	x: number,
	top: number,
	align: Spot['align'],
	room: number,
	size: { title: number; sub: number },
	heavy = false,
	subRoom = room
) {
	const lines = words.named ? halves(words.title, room, size.title) : [words.title];
	let y = top + Math.round(size.title * 0.97);
	const out = lines.map((line, i): Caption => {
		if (i) y += Math.round(size.title * 1.08);
		return { ...caption(spot(x, y, size.title, align), [line], room, true), headline: true };
	});
	y += Math.round(size.sub * 1.45);
	out.push({ ...caption(spot(x, y, size.sub, align), [words.sub], subRoom), whole: true });
	const route = routeLines(words, x, y + 4, align, align === 'center' ? room : 952, heavy);
	return { out: [...out, ...route.out], end: y + 4 + route.used };
}

/** `n` figures side by side across [x, x + w], each centred in its share. */
function row(n: number, x: number, w: number, y: number, size: number): Spot[] {
	return Array.from({ length: n }, (_, i) => spot(x + (w / n) * (i + 0.5), y, size, 'center'));
}

/**
 * Story, 1080 x 1920: head, track, ribbon, the large figure, the others in a
 * row; the mark at the foot. A wide track takes less height: the ribbon takes
 * some of what is left and the whole block, head included, centres in the rest.
 */
function story(aspect: number, n: number, words: Words): Layout {
	const top = 150;
	const bottom = 1750;
	const size = { title: words.named ? 112 : 64, sub: 42 };
	const headH = head(words, 80, 0, 'left', 920, size).end + 50;
	const hero = n ? 236 : 0;
	const rest = n > 1 ? 190 : 0;
	const fixed = headH + 50 + 150 + hero + rest;
	const room = bottom - top - fixed;
	const h = clamp(920 / aspect + 60, 320, room);
	const grow = Math.min((room - h) * 0.35, 150);
	const y0 = top + (room - h - grow) / 2;
	const y = y0 + headH;
	const ribbon = { x: 80, y: y + h + 50, w: 920, h: 150 + grow };
	const heroY = ribbon.y + ribbon.h + 228;
	// Under the device's name the large figure is second, not first.
	const big = spot(540, heroY, words.named ? 170 : 220, 'center');
	return {
		height: 1920,
		track: { x: 80, y, w: 920, h },
		ribbon,
		captions: head(words, 80, y0, 'left', 920, size).out,
		figures: n ? [big, ...row(n - 1, 50, 980, heroY + 142, 84)] : [],
		mark: spot(540, 1844, 40, 'center')
	};
}

/**
 * Square, 1080 x 1080. A wide track lies over ribbon and one row of figures; a
 * tall one stands beside a column of them.
 */
function square(aspect: number, n: number, words: Words): Layout {
	// The head's room ends before the mark in the other corner.
	const size = { title: words.named ? 84 : 50, sub: 34 };
	const top0 = words.named ? 40 : 60;
	// The line under the title is below the mark and has the whole width.
	const { out: captions, end } = head(words, 64, top0, 'left', 690, size, false, 952);
	const extra = end - 164;
	const mark = spot(1016, 108, 34, 'right');
	if (aspect < 0.85 && n) {
		const gap = n > 3 ? 160 - extra / 4 : 180 - extra / 4;
		// The column starts lower by most of what the captions took, clear of them.
		const first = 510 + extra * 0.8 - ((n - 1) * gap) / 2;
		return {
			height: 1080,
			track: { x: 48, y: 196 + extra, w: 620, h: 690 - extra },
			ribbon: { x: 64, y: 920, w: 952, h: 104 },
			captions,
			mark,
			figures: Array.from({ length: n }, (_, i) =>
				spot(1016, first + i * gap + (i ? 24 : 0), i ? 76 : words.named ? 112 : 132, 'right')
			)
		};
	}
	const trackH = (n ? 520 : 690) - extra;
	const top = 188 + extra;
	const hero = spot(64, 966, words.named ? 96 : n > 1 ? 112 : 140);
	return {
		height: 1080,
		track: { x: 48, y: top, w: 984, h: trackH },
		ribbon: { x: 64, y: top + trackH + 24, w: 952, h: 96 },
		captions,
		mark,
		figures: n ? [hero, ...row(n - 1, 440, 600, 966, 66)] : []
	};
}

/** Sticker: as tall as its content, the head over the line and the figures under it. */
function sticker(aspect: number, n: number, words: Words): Layout {
	const size = { title: words.named ? 104 : 52, sub: 40 };
	const { out: captions, end } = head(words, 540, 40, 'center', 980, size, true);
	const h = clamp(980 / aspect, 300, 900);
	const y = end + 40;
	const heroY = y + h + 180;
	const restY = heroY + (n > 1 ? 136 : 0);
	const markY = (n ? restY : y + h) + 150;
	return {
		// Room at the foot for the map's credit.
		height: Math.round(markY + 56),
		track: { x: 50, y, w: 980, h },
		ribbon: null,
		figures: n
			? [
					spot(540, heroY, words.named ? 140 : 170, 'center'),
					...row(n - 1, 40, 1000, restY + 8, 80)
				]
			: [],
		captions,
		mark: spot(540, markY, 36, 'center')
	};
}

const LAYOUTS = { story, square, sticker };

/** The plane fitted into the track's box, with room for the line's width and the end marks. */
function fitInside(plane: Plane, { x, y, w, h }: Box) {
	const pad = 30;
	return fit(plane, { x: x + pad, y: y + pad, w: w - 2 * pad, h: h - 2 * pad });
}

/** What a drive's and a review's picture have alike: the layout's words and the map under them. */
function frame(
	{ format, ground, map }: Pick<PictureChoices, 'format' | 'ground' | 'map'>,
	layout: Layout,
	values: Value[],
	fitted: ReturnType<typeof fit> | null
) {
	return {
		format,
		ground,
		width: 1080,
		height: layout.height,
		captions: layout.captions,
		figures: values.map((v, i) => ({ ...v, ...layout.figures[i], hero: i === 0 })),
		mark: layout.mark,
		bare: format === 'sticker' && !map,
		view: fitted?.view(1080, layout.height) ?? null,
		// In the lower right corner, under everything; inside the sticker's round corner.
		credit: spot(format === 'sticker' ? 1040 : 1064, layout.height - 14, 22, 'right')
	};
}

/** Both ends, or the one when they read the same. */
const once = ([a, b]: readonly string[]) => (a === b ? [a] : [a, b]);

/** When the drive ran; an end on another day names it. */
function span(from: number, to: number): string {
	const end = clockAt(to);
	// One time where both read the same.
	if (dateText(from) === dateText(to)) return once([clockAt(from), end]).join('–');
	return `${clockAt(from)} – ${shortDate(to)} ${end}`;
}

export function buildPicture(
	points: readonly PicturePoint[],
	stats: PictureStats | null,
	from: number,
	to: number,
	choices: PictureChoices,
	names: PictureNames = {}
): PictureModel {
	const runs = splitRuns(points);
	const plane = project(runs);
	const values = figuresOf(stats);
	const ends = pictureEnds(points);
	const said = choices.placeNames && ends ? names.places : null;
	const coords =
		choices.coordinates && ends
			? ends.map((e) => `${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}`)
			: null;
	const day = weekdayDate(from);
	const clock = span(from, to);
	const device = choices.deviceName && names.device;
	const words: Words = {
		title: device || day,
		sub: device ? `${day} · ${clock}` : clock,
		named: !!device,
		places: said ? once(said) : null,
		coords: coords && once(coords)
	};
	const layout = LAYOUTS[choices.format](runs.length ? plane.aspect : 1, values.length, words);

	const fitted = runs.length ? fitInside(plane, layout.track) : null;
	const at = fitted?.at ?? ((p: Dot) => p);
	const full = plane.runs.map((run) => run.map((p) => ({ ...at(p), kmh: p.speed, way: p.way })));
	// Up to four kept per step, so a step of 2 px holds it to two per pixel.
	const thinned = full.map((run) => thin(run, 2));
	let length = 0;
	for (const run of thinned)
		for (let i = 1; i < run.length; i++)
			length += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
	// A line that winds over itself many times gets thinner, so it stays a line.
	const lineWidth = length > 14_000 ? 9 : length > 7_000 ? 13 : length > 3_500 ? 18 : 22;

	// Averaged over every fix, then thinned: thinning keeps the extremes, so an average
	// taken after it would lean towards them.
	const drawn = full.map((run) => thin(smooth(run, lineWidth), 2));
	const stops = stopsOf(plane.runs);

	const first = drawn[0]?.[0];
	const lastRun = drawn[drawn.length - 1];
	return {
		...frame(choices, layout, values, fitted),
		lineWidth,
		runs: drawn,
		start: first ? { x: first.x, y: first.y } : null,
		end: lastRun ? { x: lastRun[lastRun.length - 1].x, y: lastRun[lastRun.length - 1].y } : null,
		stops: stops.map((s) => ({ ...at(s), way: s.way })),
		ribbon: layout.ribbon && ribbonOf(runs, stops, layout.ribbon)
	};
}

export interface ReviewPicture {
	data: ReviewData;
	ways: readonly Way[];
	/** What the line art is fitted to. */
	bounds: Bounds | null;
	/** The grid the ways are counted on, metres: that of their points at this frame. */
	cell: number;
}

/** Widths of the web's lines, once to most, px. */
export const WEB_WIDTHS = [5, 6, 7.5, 9];

/** The figures a review's picture carries, distance first. */
export function reviewFigures({ figures: f }: ReviewData): Value[] {
	if (!f.drives) return [];
	return [
		{ value: fmtKm(f.distanceM / 1000), unit: 'km', label: 'Distance' },
		{ value: String(f.drives), unit: '', label: f.drives === 1 ? 'Drive' : 'Drives' },
		{ value: fmtDuration(f.drivingS), unit: '', label: 'On the move' },
		{ value: String(f.daysDriven), unit: '', label: 'Days with drives' }
	];
}

/** A row per year, a cell per month, filling `box`. */
function monthsIn(data: ReviewData, box: Box): NonNullable<PictureModel['calendar']> {
	const months = monthsOf(data.days, data.from, data.to);
	const max = Math.max(1000, ...months.map((o) => o.m));
	const w = box.w / 12;
	const h = Math.min(box.h / (months.length / 12), w);
	const y0 = box.y + (box.h - (months.length / 12) * h) / 2;
	return months.map((o, i) => {
		const at = {
			x: box.x + (i % 12) * w,
			y: y0 + Math.floor(i / 12) * h,
			w: w * 0.9,
			h: h * 0.82
		};
		return o.rec ? { ...at, t: o.drove ? dayShare(o.m, max, MONTH_KNEE_M) : null } : at;
	});
}

/** The period's days inside `box`: a strip for a month, weeks in columns for a year. */
function calendarOf(data: ReviewData, box: Box): NonNullable<PictureModel['calendar']> {
	const year = parseReviewPeriod(data.period)?.kind === 'year';
	const all = daysBetween(data.from, dayAfter(data.to));
	const driven = new Map(data.days.map(([day, m, first]) => [day, first ? m : null]));
	const max = longestDayM(data.days);
	const lead = year ? weekday(all[0]) : 0;
	const cols = year ? Math.ceil((lead + all.length) / 7) : all.length;
	const rows = year ? 7 : 1;
	const step = Math.min(box.w / cols, box.h / rows);
	const x0 = box.x + (box.w - cols * step) / 2;
	const y0 = box.y + (box.h - rows * step) / 2;
	const side = step * 0.82;
	return all.map((day, i) => {
		const m = driven.get(day);
		const col = year ? Math.floor((lead + i) / 7) : i;
		const row = year ? (lead + i) % 7 : 0;
		const at = { x: x0 + col * step, y: y0 + row * step, w: side, h: side };
		// A day without data stays empty.
		return m === undefined ? at : { ...at, t: m === null ? null : dayShare(m, max) };
	});
}

/** A month or a year as a picture, through the same layouts and drawing as a drive. */
export function buildReview(
	{ data, ways, bounds, cell }: ReviewPicture,
	choices: Pick<PictureChoices, 'format' | 'ground' | 'map' | 'deviceName' | 'placeNames'>,
	names: { device?: string | null; places?: string | null } = {}
): PictureModel {
	const period = parseReviewPeriod(data.period)!;
	const title = periodTitle(period, { first: data.from, last: data.to });
	const sub = data.running ? `so far, to ${fullDate(data.today)}` : 'in review';
	const values = reviewFigures(data);
	const device = choices.deviceName && names.device;
	const words: Words = {
		title: device || title,
		sub: device ? `${title} · ${sub}` : sub,
		named: !!device,
		places: choices.placeNames && names.places ? [names.places] : null,
		coords: null
	};
	const corners = bounds?.map(([lng, lat]) => ({ lng, lat, ts: 0, speed: 0, way: 0 }));
	const plane = project(corners ? [corners] : []);
	const layout = LAYOUTS[choices.format](corners ? plane.aspect : 1, values.length, words);
	const fitted = corners ? fitInside(plane, layout.track) : null;
	const web =
		bounds && fitted
			? countWays(ways, cell).map((level) =>
					level.map((way) =>
						way.map(([lng, lat]) => fitted.at(mercator(lat, lng)) as { x: number; y: number })
					)
				)
			: [];
	return {
		...frame(choices, layout, values, fitted),
		lineWidth: WEB_WIDTHS[0],
		runs: [],
		start: null,
		end: null,
		stops: [],
		ribbon: null,
		web,
		calendar: layout.ribbon
			? (period.kind === 'all' ? monthsIn : calendarOf)(data, layout.ribbon)
			: undefined,
		// The column of figures beside a tall track is not to be drawn over.
		clip: {
			x: 0,
			y: layout.track.y - 10,
			w: layout.figures.some((f) => f.align === 'right') ? layout.track.x + layout.track.w : 1080,
			h: layout.track.h + 20
		}
	};
}
