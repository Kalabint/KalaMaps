/**
 * The drive picture as drawing data: what goes where, in output pixels. Track,
 * totals and choices in; draw.ts paints the result and adds nothing of its own.
 */
import { fmtDistance, fmtDuration } from '$lib/utils/route_eta.js';
import { hideEnds, splitRuns, thin, type PicturePoint, type WayPoint } from './track';

export type PictureFormat = 'story' | 'square' | 'sticker';
export type PictureGround = 'night' | 'day';

export interface PictureChoices {
	format: PictureFormat;
	ground: PictureGround;
	/** Cut a stretch off both ends of line, ribbon and profile. */
	hideEnds: boolean;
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
	day: Spot & { text: string };
	time: Spot & { text: string };
	figures: Figure[];
	mark: Spot;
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
function fit(plane: Plane, box: Box): (p: Dot) => Dot {
	const { x0, x1, y0, y1 } = plane.bounds;
	const k = Math.min(
		box.w / Math.max(x1 - x0, plane.minSpan),
		box.h / Math.max(y1 - y0, plane.minSpan)
	);
	return (p) => ({
		x: box.x + box.w / 2 + (p.x - (x0 + x1) / 2) * k,
		y: box.y + box.h / 2 + (p.y - (y0 + y1) / 2) * k
	});
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function stopsOf(runs: (WayPoint & Dot)[][], at: (p: Dot) => Dot): Dot[] {
	const out: Dot[] = [];
	for (const run of runs) {
		let since = -1;
		for (let i = 0; i <= run.length; i++) {
			const standing = i < run.length && run[i].speed < 3;
			if (standing && since < 0) since = i;
			if (standing || since < 0) continue;
			// A stand at the run's edge is the start or end, which has its own mark.
			if (since > 0 && i < run.length && run[i].ts - run[since].ts >= STOP_S * 1000)
				out.push(at(run[since]));
			since = -1;
		}
	}
	return out;
}

/** Height differences under this are drawn small, so a flat drive does not look alpine. */
const MIN_RELIEF_M = 150;
/** A drive flatter than this shows no profile: it would be a bar under the ribbon. */
const FLAT_M = 20;

function ribbonOf(runs: WayPoint[][], box: Box): Ribbon | null {
	const all = runs.flat();
	if (all.length < 2) return null;
	const way0 = all[0].way;
	const span = all[all.length - 1].way - way0;
	const top = all.reduce((m, p) => Math.max(m, p.speed), 0);
	if (span <= 0 || top <= 0) return null;
	const x = (way: number) => box.x + ((way - way0) / span) * box.w;
	const ceil = Math.max(top, 30);
	const speed = runs.map((run) =>
		thin(
			run.map((p) => ({
				x: x(p.way),
				y: box.y + box.h * (1 - p.speed / ceil),
				kmh: p.speed
			})),
			2
		)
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
	day: Spot;
	time: Spot;
	figures: Spot[];
	mark: Spot;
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
function story(aspect: number, n: number): Layout {
	const top = 150;
	const bottom = 1750;
	const head = 176;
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
		day: spot(80, y0 + 62, 64),
		time: spot(80, y0 + 122, 42),
		figures: n ? [spot(540, heroY, 220, 'center'), ...row(n - 1, 50, 980, heroY + 142, 84)] : [],
		mark: spot(540, 1844, 40, 'center')
	};
}

/**
 * Square, 1080 x 1080. A wide track lies over ribbon and one row of figures; a
 * tall one stands beside a column of them.
 */
function square(aspect: number, n: number): Layout {
	const day = spot(64, 108, 50);
	const time = spot(64, 160, 34);
	const mark = spot(1016, 108, 34, 'right');
	if (aspect < 0.85 && n) {
		const gap = n > 3 ? 160 : 180;
		const first = 510 - ((n - 1) * gap) / 2;
		return {
			height: 1080,
			track: { x: 48, y: 196, w: 620, h: 690 },
			ribbon: { x: 64, y: 920, w: 952, h: 104 },
			day,
			time,
			mark,
			figures: Array.from({ length: n }, (_, i) =>
				spot(1016, first + i * gap + (i ? 24 : 0), i ? 76 : 132, 'right')
			)
		};
	}
	const trackH = n ? 520 : 690;
	const hero = spot(64, 966, n > 1 ? 112 : 140);
	return {
		height: 1080,
		track: { x: 48, y: 188, w: 984, h: trackH },
		ribbon: { x: 64, y: 188 + trackH + 24, w: 952, h: 96 },
		day,
		time,
		mark,
		figures: n ? [hero, ...row(n - 1, 440, 600, 966, 66)] : []
	};
}

/** Sticker: as tall as its content, the line and the figures under it. */
function sticker(aspect: number, n: number): Layout {
	const h = clamp(980 / aspect, 300, 900);
	const y = 50;
	const heroY = y + h + 190;
	const restY = heroY + (n > 1 ? 136 : 0);
	const footY = (n ? restY : y + h) + 150;
	return {
		height: Math.round(footY + 88),
		track: { x: 50, y, w: 980, h },
		ribbon: null,
		figures: n ? [spot(540, heroY, 170, 'center'), ...row(n - 1, 40, 1000, restY + 8, 80)] : [],
		day: spot(540, footY, 40, 'center'),
		time: spot(540, footY, 40, 'center'),
		mark: spot(540, footY + 60, 36, 'center')
	};
}

const LAYOUTS = { story, square, sticker };

export function buildPicture(
	points: readonly PicturePoint[],
	stats: PictureStats | null,
	from: number,
	choices: PictureChoices
): PictureModel {
	let runs = splitRuns(points);
	if (choices.hideEnds) runs = hideEnds(runs);
	const plane = project(runs);
	const values = figuresOf(stats);
	const layout = LAYOUTS[choices.format](runs.length ? plane.aspect : 1, values.length);

	// Room inside the box for the line's own width and the end marks.
	const pad = 30;
	const inner = {
		x: layout.track.x + pad,
		y: layout.track.y + pad,
		w: layout.track.w - 2 * pad,
		h: layout.track.h - 2 * pad
	};
	const at = runs.length ? fit(plane, inner) : (p: Dot) => p;
	const full = plane.runs.map((run) => run.map((p) => ({ ...at(p), kmh: p.speed })));
	// Up to four kept per step, so a step of 2 px holds it to two per pixel.
	const drawn = full.map((run) => thin(run, 2));
	let length = 0;
	for (const run of drawn)
		for (let i = 1; i < run.length; i++)
			length += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
	// A line that winds over itself many times gets thinner, so it stays a line.
	const lineWidth = length > 14_000 ? 9 : length > 7_000 ? 13 : length > 3_500 ? 18 : 22;

	const first = drawn[0]?.[0];
	const lastRun = drawn[drawn.length - 1];
	const when = new Date(from);
	const day = when.toLocaleDateString(undefined, {
		weekday: 'long',
		day: 'numeric',
		month: 'long'
	});
	const year = when.getFullYear();
	const clock = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	const oneLine = choices.format === 'sticker';

	return {
		format: choices.format,
		ground: choices.ground,
		width: 1080,
		height: layout.height,
		lineWidth,
		runs: drawn,
		start: first ? { x: first.x, y: first.y } : null,
		end: lastRun ? { x: lastRun[lastRun.length - 1].x, y: lastRun[lastRun.length - 1].y } : null,
		stops: stopsOf(plane.runs, at),
		ribbon: layout.ribbon && ribbonOf(runs, layout.ribbon),
		day: { ...layout.day, text: oneLine ? `${day} ${year} · ${clock}` : day },
		time: { ...layout.time, text: oneLine ? '' : `${year} · ${clock}` },
		figures: values.map((v, i) => ({ ...v, ...layout.figures[i], hero: i === 0 })),
		mark: layout.mark
	};
}
