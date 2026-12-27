/**
 * The drive picture as drawing data: what goes where, in output pixels. Track,
 * totals and choices in; draw.ts paints the result and adds nothing of its own.
 */
import { fmtDistance, fmtDuration } from '$lib/utils/route_eta.js';
import { hideEnds, pictureEnds, splitRuns, thin, type PicturePoint, type WayPoint } from './track';

export type PictureFormat = 'story' | 'square' | 'sticker';
export type PictureGround = 'night' | 'day';

export interface PictureChoices {
	format: PictureFormat;
	ground: PictureGround;
	/** Cut a stretch off both ends of line, ribbon and profile. */
	hideEnds: boolean;
	/** What the maker adds to the picture; each is off until switched on. */
	deviceName: boolean;
	placeNames: boolean;
	coordinates: boolean;
	/** The map behind the line; a sticker is transparent and has none. */
	map: boolean;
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
	/** At the ends of the drawn line (pictureEnds with the same hideEnds). */
	places?: readonly [string, string] | null;
}

/** A line of text made of parts; draw.ts cuts the longest until it fits `room`. */
export interface Caption extends Spot {
	parts: string[];
	join: string;
	room: number;
	/** In the text colour and heavier, not muted. */
	strong: boolean;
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
	stops: Dot[];
	ribbon: Ribbon | null;
	/** Date, time and the lines the switches add. */
	captions: Caption[];
	figures: Figure[];
	mark: Spot;
	/** null for a sticker and for a picture without a line. */
	view: MapView | null;
	/** Where the map's credit goes; drawn only when there is a map. */
	credit: Spot;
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
	if (stats.maxKmh > 0)
		out.push({ value: String(Math.round(stats.maxKmh)), unit: 'km/h', label: 'Top speed' });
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
	const alts = all.flatMap((p) => (p.alt ? [p.alt] : []));
	let height: Dot[][] = [];
	const lo = alts.reduce((m, a) => Math.min(m, a), Infinity);
	const hi = alts.reduce((m, a) => Math.max(m, a), -Infinity);
	if (alts.length > all.length / 2 && hi - lo >= FLAT_M) {
		const range = Math.max(hi - lo, MIN_RELIEF_M);
		height = runs.map((run) =>
			thin(
				run.flatMap((p) =>
					p.alt
						? [
								{
									x: x(p.way),
									// Under the speed line for the most part, so the two read apart.
									y: box.y + box.h * (1 - 0.1 - ((p.alt - lo) / range) * 0.55),
									kmh: p.alt
								}
							]
						: []
				),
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

/** What the captions say; null or empty lines are not laid out. */
interface Words {
	day: string;
	year: string;
	clock: string;
	device: string | null;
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

/** `n` figures side by side across [x, x + w], each centred in its share. */
function row(n: number, x: number, w: number, y: number, size: number): Spot[] {
	return Array.from({ length: n }, (_, i) => spot(x + (w / n) * (i + 0.5), y, size, 'center'));
}

/**
 * Story, 1080 x 1920: date, track, ribbon, the large figure, the others in a
 * row; the mark at the foot. A wide track takes less height: the ribbon takes
 * some of what is left and the whole block, date included, centres in the rest.
 */
function story(aspect: number, n: number, words: Words): Layout {
	const top = 150;
	const bottom = 1750;
	const extra = routeLines(words, 0, 0, 'left', 920).used;
	const head = 176 + extra;
	const hero = n ? 236 : 0;
	const rest = n > 1 ? 190 : 0;
	const fixed = head + 50 + 150 + hero + rest;
	const room = bottom - top - fixed;
	const h = clamp(920 / aspect + 60, 320, room);
	const grow = Math.min((room - h) * 0.35, 150);
	const y0 = top + (room - h - grow) / 2;
	const y = y0 + head;
	const ribbon = { x: 80, y: y + h + 50, w: 920, h: 150 + grow };
	const heroY = ribbon.y + ribbon.h + 228;
	return {
		height: 1920,
		track: { x: 80, y, w: 920, h },
		ribbon,
		captions: [
			caption(spot(80, y0 + 62, 64), [words.day], 920, true),
			caption(
				spot(80, y0 + 122, 42),
				[`${words.year} · ${words.clock}`, ...(words.device ? [words.device] : [])],
				920
			),
			...routeLines(words, 80, y0 + 126, 'left', 920).out
		],
		figures: n ? [spot(540, heroY, 220, 'center'), ...row(n - 1, 50, 980, heroY + 142, 84)] : [],
		mark: spot(540, 1844, 40, 'center')
	};
}

/**
 * Square, 1080 x 1080. A wide track lies over ribbon and one row of figures; a
 * tall one stands beside a column of them.
 */
function square(aspect: number, n: number, words: Words): Layout {
	const route = routeLines(words, 64, 164, 'left', 952);
	const extra = route.used;
	const captions = [
		caption(spot(64, 108, 50), [words.day], 700, true),
		caption(
			spot(64, 160, 34),
			[`${words.year} · ${words.clock}`, ...(words.device ? [words.device] : [])],
			952
		),
		...route.out
	];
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
				spot(1016, first + i * gap + (i ? 24 : 0), i ? 76 : 132, 'right')
			)
		};
	}
	const trackH = (n ? 520 : 690) - extra;
	const top = 188 + extra;
	const hero = spot(64, 966, n > 1 ? 112 : 140);
	return {
		height: 1080,
		track: { x: 48, y: top, w: 984, h: trackH },
		ribbon: { x: 64, y: top + trackH + 24, w: 952, h: 96 },
		captions,
		mark,
		figures: n ? [hero, ...row(n - 1, 440, 600, 966, 66)] : []
	};
}

/** Sticker: as tall as its content, the line and the figures under it. */
function sticker(aspect: number, n: number, words: Words): Layout {
	const h = clamp(980 / aspect, 300, 900);
	const y = 50;
	const heroY = y + h + 190;
	const restY = heroY + (n > 1 ? 136 : 0);
	const footY = (n ? restY : y + h) + 150;
	// The device's name has a line of its own here: the date line is full.
	const device = words.device ? 52 : 0;
	const route = routeLines(words, 540, footY + device, 'center', 980, true);
	const end = footY + device + route.used;
	return {
		height: Math.round(end + 88),
		track: { x: 50, y, w: 980, h },
		ribbon: null,
		figures: n ? [spot(540, heroY, 170, 'center'), ...row(n - 1, 40, 1000, restY + 8, 80)] : [],
		captions: [
			caption(
				spot(540, footY, 40, 'center'),
				[`${words.day} ${words.year} · ${words.clock}`],
				980,
				true
			),
			...(words.device
				? [caption(spot(540, footY + device, 40, 'center'), [words.device], 980, true)]
				: []),
			...route.out
		],
		mark: spot(540, end + 60, 36, 'center')
	};
}

const LAYOUTS = { story, square, sticker };

/** Both ends, or the one when they read the same. */
const once = ([a, b]: readonly string[]) => (a === b ? [a] : [a, b]);

export function buildPicture(
	points: readonly PicturePoint[],
	stats: PictureStats | null,
	from: number,
	choices: PictureChoices,
	names: PictureNames = {}
): PictureModel {
	let runs = splitRuns(points);
	if (choices.hideEnds) runs = hideEnds(runs);
	const plane = project(runs);
	const values = figuresOf(stats);
	const when = new Date(from);
	const ends = pictureEnds(points, choices.hideEnds);
	const said = choices.placeNames && ends ? names.places : null;
	const coords =
		choices.coordinates && ends
			? ends.map((e) => `${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}`)
			: null;
	const words: Words = {
		day: when.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
		year: String(when.getFullYear()),
		clock: when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
		device: (choices.deviceName && names.device) || null,
		places: said ? once(said) : null,
		coords: coords && once(coords)
	};
	const layout = LAYOUTS[choices.format](runs.length ? plane.aspect : 1, values.length, words);

	// Room inside the box for the line's own width and the end marks.
	const pad = 30;
	const inner = {
		x: layout.track.x + pad,
		y: layout.track.y + pad,
		w: layout.track.w - 2 * pad,
		h: layout.track.h - 2 * pad
	};
	const fitted = runs.length ? fit(plane, inner) : null;
	const at = fitted?.at ?? ((p: Dot) => p);
	const full = plane.runs.map((run) => run.map((p) => ({ ...at(p), kmh: p.speed })));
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
		format: choices.format,
		ground: choices.ground,
		width: 1080,
		height: layout.height,
		lineWidth,
		runs: drawn,
		start: first ? { x: first.x, y: first.y } : null,
		end: lastRun ? { x: lastRun[lastRun.length - 1].x, y: lastRun[lastRun.length - 1].y } : null,
		stops: stops.map(at),
		ribbon: layout.ribbon && ribbonOf(runs, stops, layout.ribbon),
		captions: layout.captions,
		figures: values.map((v, i) => ({ ...v, ...layout.figures[i], hero: i === 0 })),
		mark: layout.mark,
		view: choices.format === 'sticker' ? null : (fitted?.view(1080, layout.height) ?? null),
		// In the lower right corner, under everything.
		credit: spot(1064, layout.height - 14, 22, 'right')
	};
}
