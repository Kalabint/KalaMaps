/**
 * Paints a PictureModel on a 2D context at its own pixel size. Speed colours are
 * the app's Turbo scale; ground and ink come from theme.css (pictureInk).
 */
import { speedColorKmh, turboColor } from '$lib/utils/colormap';
import { calendarShade } from './calendar';
import { FULL_CREDIT } from './basemap';
import { DATA_CREDIT } from '$lib/publicConfig';
import {
	WEB_WIDTHS,
	type Caption,
	type Dot,
	type Figure,
	type LinePoint,
	type PictureModel,
	type Ribbon,
	type Spot
} from './model';

/** A review's ways, once to most often, per ground (theme.css); the page's map uses them too. */
export const WEB_TOKENS = {
	night: [
		'--km-pic-night-web-1',
		'--km-pic-night-web-2',
		'--km-pic-night-web-3',
		'--km-pic-night-web-4'
	],
	day: ['--km-pic-day-web-1', '--km-pic-day-web-2', '--km-pic-day-web-3', '--km-pic-day-web-4']
};

export interface Ink {
	ground: string;
	/** The ground's lighter corner. */
	lift: string;
	text: string;
	muted: string;
	/** Under the line: what keeps its dark blues and pale greens off the ground. */
	rim: string;
	/** The height profile's fill. */
	relief: string;
	/** The sticker's soft shadow and the outline round its glyphs. */
	halo: string;
	outline: string;
	/** Over the map: under the text, and the same colour run out to nothing. */
	scrim: string;
	clear: string;
	/** A review's ways, driven once to most often. */
	web: string[];
}

/** The ink of a ground, read from theme.css: the same in both of the app's modes. */
export function pictureInk(model: Pick<PictureModel, 'bare' | 'ground'>): Ink {
	const css = getComputedStyle(document.documentElement);
	const v = (name: string) => css.getPropertyValue(name).trim();
	const night: Ink = {
		ground: v('--km-pic-night-ground'),
		lift: v('--km-pic-night-lift'),
		text: v('--km-pic-night-text'),
		muted: v('--km-pic-night-muted'),
		rim: v('--km-pic-night-rim'),
		relief: v('--km-pic-night-relief'),
		halo: v('--km-pic-halo'),
		outline: v('--km-pic-outline'),
		scrim: v('--km-pic-night-scrim'),
		clear: v('--km-pic-night-clear'),
		web: WEB_TOKENS.night.map(v)
	};
	const day: Ink = {
		ground: v('--km-pic-day-ground'),
		lift: v('--km-pic-day-lift'),
		text: v('--km-pic-day-text'),
		muted: v('--km-pic-day-muted'),
		rim: v('--km-pic-day-rim'),
		relief: v('--km-pic-day-relief'),
		halo: v('--km-pic-halo'),
		outline: v('--km-pic-outline'),
		scrim: v('--km-pic-day-scrim'),
		clear: v('--km-pic-day-clear'),
		web: WEB_TOKENS.day.map(v)
	};
	const ink = model.ground === 'night' ? night : day;
	if (!model.bare) return ink;
	// On a photo: one ink, outlined dark by night and in the bright ground by day.
	const edge = model.ground === 'day' && { halo: ink.ground, outline: ink.ground };
	return { ...ink, muted: ink.text, rim: ink.text, ...edge };
}

export const rgb = (kmh: number, alpha = 1) => {
	const [r, g, b] = speedColorKmh(kmh);
	return `rgb(${r} ${g} ${b} / ${alpha})`; // theme-lint: data colour (Turbo speed scale)
};

export function path(ctx: CanvasRenderingContext2D, runs: readonly (readonly Dot[])[]): void {
	ctx.beginPath();
	for (const run of runs) run.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
}

/** Each step in its own colour; round caps over opaque strokes leave no seams. */
export function speedStrokes(ctx: CanvasRenderingContext2D, runs: readonly LinePoint[][]): void {
	for (const run of runs)
		for (let i = 1; i < run.length; i++) {
			const a = run[i - 1];
			const b = run[i];
			ctx.strokeStyle = rgb((a.kmh + b.kmh) / 2);
			ctx.beginPath();
			ctx.moveTo(a.x, a.y);
			ctx.lineTo(b.x, b.y);
			ctx.stroke();
		}
}

export function disc(ctx: CanvasRenderingContext2D, p: Dot, r: number, fill: string): void {
	ctx.fillStyle = fill;
	ctx.beginPath();
	ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
	ctx.fill();
}

/** The casing's width under a line of this picture. */
export const rimWidth = (m: PictureModel) => m.lineWidth + (m.bare ? 7 : 6);

/** Stands, start (a ring) and end (a full dot). */
export function marks(
	ctx: CanvasRenderingContext2D,
	m: Pick<PictureModel, 'bare' | 'lineWidth' | 'stops' | 'start' | 'end'>,
	ink: Ink
): void {
	const w = m.lineWidth;
	const dark = m.bare ? ink.halo : ink.ground;
	for (const p of m.stops) {
		disc(ctx, p, w * 0.62, dark);
		disc(ctx, p, w * 0.34, ink.text);
	}
	if (m.start) {
		disc(ctx, m.start, w * 0.95, ink.text);
		disc(ctx, m.start, w * 0.55, dark);
	}
	if (m.end) {
		disc(ctx, m.end, w * 0.95, dark);
		disc(ctx, m.end, w * 0.65, ink.text);
	}
}

function track(ctx: CanvasRenderingContext2D, m: PictureModel, ink: Ink, onMap: boolean): void {
	const w = m.lineWidth;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.save();
	if (m.bare) {
		ctx.shadowColor = ink.halo;
		ctx.shadowBlur = 22;
	}
	// One stroke for the whole rim: drawn step by step its alpha would pile up.
	ctx.strokeStyle = ink.rim;
	ctx.lineWidth = rimWidth(m);
	path(ctx, m.runs);
	ctx.stroke();
	// Over a map the casing is laid twice: the line has to win against its roads.
	if (onMap) ctx.stroke();
	ctx.restore();
	ctx.lineWidth = w;
	speedStrokes(ctx, m.runs);
	marks(ctx, m, ink);
}

export function ribbon(ctx: CanvasRenderingContext2D, r: Ribbon, ink: Ink): void {
	const foot = r.y + r.h;
	// The foot is 0 km/h: without it a ribbon of one speed floats.
	ctx.fillStyle = ink.relief;
	ctx.fillRect(r.x, foot, r.w, 2);
	for (const run of r.height) {
		if (run.length < 2) continue;
		path(ctx, [run]);
		ctx.lineTo(run[run.length - 1].x, foot);
		ctx.lineTo(run[0].x, foot);
		ctx.fill();
	}
	ctx.lineCap = 'round';
	ctx.lineWidth = 6;
	speedStrokes(ctx, r.speed);
}

/** Keeps what follows to where a review's ways may be drawn; the caller restores. */
export function clipWeb(ctx: CanvasRenderingContext2D, m: PictureModel): void {
	ctx.save();
	if (m.clip) {
		ctx.beginPath();
		ctx.rect(m.clip.x, m.clip.y, m.clip.w, m.clip.h);
		ctx.clip();
	}
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
}

export function webRims(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	levels: Dot[][][]
): void {
	ctx.strokeStyle = m.bare ? ink.halo : ink.ground;
	levels.forEach((ways, i) => {
		ctx.lineWidth = WEB_WIDTHS[i] + 6;
		path(ctx, ways);
		ctx.stroke();
	});
}

/** A review's ways: brighter (on a bright ground deeper) and wider the more often. */
export function webLines(ctx: CanvasRenderingContext2D, ink: Ink, levels: Dot[][][]): void {
	levels.forEach((ways, i) => {
		ctx.strokeStyle = ink.web[i];
		ctx.lineWidth = WEB_WIDTHS[i];
		path(ctx, ways);
		ctx.stroke();
	});
}

function web(ctx: CanvasRenderingContext2D, m: PictureModel, ink: Ink): void {
	clipWeb(ctx, m);
	// All rims first: one level's rim must not cut through another's line.
	webRims(ctx, m, ink, m.web!);
	webLines(ctx, ink, m.web!);
	ctx.restore();
}

/** One day, or a month of the whole record: the outline without data, else filled. Its path stays current. */
export function calendarCell(
	ctx: CanvasRenderingContext2D,
	d: NonNullable<PictureModel['calendar']>[number],
	ink: Ink
): void {
	ctx.beginPath();
	ctx.roundRect(d.x, d.y, d.w, d.h, Math.min(d.w, d.h) * 0.2);
	if (d.t === undefined) {
		ctx.strokeStyle = ink.relief;
		ctx.lineWidth = 1.5;
		ctx.stroke();
		return;
	}
	if (d.t === null) ctx.fillStyle = ink.relief;
	else {
		const [r, g, b] = turboColor(calendarShade(d.t));
		ctx.fillStyle = `rgb(${r} ${g} ${b})`; // theme-lint: data colour (Turbo distance scale)
	}
	ctx.fill();
}

interface Part {
	text: string;
	size: number;
	gap: number;
}

/** A value and its unit, letters and units set smaller than the digits. */
function parts(value: string, unit: string, size: number): Part[] {
	const out = (value.match(/[\d.,:]+|[^\d.,:\s]+/g) ?? []).map((text, i, all) => {
		const digits = /\d/.test(text);
		return {
			text,
			size: digits ? size : size * 0.46,
			gap: i === all.length - 1 ? 0 : digits ? size * 0.04 : size * 0.18
		};
	});
	if (unit && out.length) {
		out[out.length - 1].gap = size * 0.1;
		out.push({ text: unit, size: size * (size > 100 ? 0.32 : 0.46), gap: 0 });
	}
	return out;
}

export const font = (family: string, weight: number, size: number) =>
	`${weight} ${size}px ${family}`;

/** Draws the sticker's soft outline round each glyph; null on a ground. */
type Outline = string | null;

function write(
	ctx: CanvasRenderingContext2D,
	text: string,
	x: number,
	y: number,
	outline: Outline
): void {
	if (outline) {
		ctx.strokeStyle = outline;
		ctx.lineWidth = 7;
		ctx.lineJoin = 'round';
		ctx.strokeText(text, x, y);
	}
	ctx.fillText(text, x, y);
}

/** Width of `text` with every digit in the widest digit's cell (tabular numerals). */
function widthOf(ctx: CanvasRenderingContext2D, text: string): number {
	return cells(ctx, text).reduce((s, c) => s + c.w, 0);
}

function cells(ctx: CanvasRenderingContext2D, text: string) {
	let cell = 0;
	for (let d = 0; d < 10; d++) cell = Math.max(cell, ctx.measureText(String(d)).width);
	return [...text].map((c) => {
		const own = ctx.measureText(c).width;
		return { c, own, w: /\d/.test(c) ? cell : own };
	});
}

/** `text` from `x` rightwards in those cells; the context aligns left. */
function writeCells(
	ctx: CanvasRenderingContext2D,
	text: string,
	x: number,
	y: number,
	outline: Outline
): void {
	for (const { c, own, w } of cells(ctx, text)) {
		write(ctx, c, x + (w - own) / 2, y, outline);
		x += w;
	}
}

const left = (s: Spot, width: number) =>
	s.align === 'left' ? s.x : s.align === 'right' ? s.x - width : s.x - width / 2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function figure(
	ctx: CanvasRenderingContext2D,
	f: Figure,
	ink: Ink,
	family: string,
	room: number,
	outline: Outline,
	counted?: string
): void {
	const measure = (size: number, value = f.value) =>
		parts(value, f.unit, size).map((p) => {
			ctx.font = font(family, p.size < size ? 600 : 700, p.size);
			return { ...p, width: widthOf(ctx, p.text) };
		});
	let list = measure(f.size);
	const total = () => list.reduce((s, p) => s + p.width + p.gap, 0);
	const size = total() > room ? (f.size * room) / total() : f.size;
	// Fitted to the final value, so a counting figure never changes its size.
	if (size !== f.size || counted !== undefined) list = measure(size, counted);
	let x = left(f, total());
	ctx.textAlign = 'left';
	for (const p of list) {
		const small = p.size < list[0].size;
		ctx.font = font(family, small ? 600 : 700, p.size);
		ctx.fillStyle = small ? ink.muted : ink.text;
		writeCells(ctx, p.text, x, f.y, outline);
		x += p.width + p.gap;
	}
	// The sticker's and the story's large figure needs no name: its unit says it.
	if (f.hero && f.align === 'center') return;
	// On a photo the small labels need more body.
	const label = outline ? 38 : clamp(f.size * 0.42, 30, 36);
	ctx.font = font(family, outline ? 600 : 500, label);
	ctx.fillStyle = ink.muted;
	ctx.textAlign = f.align;
	write(ctx, f.label, f.x, f.y + label * 1.5, outline);
}

function mark(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	outline: Outline
): void {
	const { size } = m.mark;
	ctx.font = font(family, 600, size);
	const name = 'KalaMaps';
	const icon = logo ? size * 1.7 : 0;
	const gap = logo ? size * 0.3 : 0;
	const x = left(m.mark, icon + gap + ctx.measureText(name).width);
	if (logo) ctx.drawImage(logo, x, m.mark.y - size * 0.37 - icon / 2, icon, icon);
	ctx.textAlign = 'left';
	ctx.fillStyle = ink.muted;
	write(ctx, name, x + icon + gap, m.mark.y, outline);
}

/** The parts joined, the longest cut with an ellipsis until the line fits `room`. */
export function fitted(
	ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
	parts: readonly string[],
	join: string,
	room: number
): string {
	// By code point, so a cut never halves a character.
	const left = parts.map((p) => [...p]);
	const cut = parts.map(() => false);
	const text = () => left.map((p, i) => p.join('').trimEnd() + (cut[i] ? '…' : '')).join(join);
	while (ctx.measureText(text()).width > room) {
		let i = 0;
		for (let k = 1; k < left.length; k++) if (left[k].length > left[i].length) i = k;
		if (left[i].length <= 1) break;
		left[i].pop();
		cut[i] = true;
	}
	return text();
}

/** How far the darkening (brightening) runs out from the text into the map, px. */
const FADE = 130;

/** Solid ground colour up to `full` along one axis, run out into the map at `gone`. */
function shade(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	axis: 'x' | 'y',
	full: number,
	gone: number
): void {
	const down = axis === 'y';
	const g = ctx.createLinearGradient(
		down ? 0 : full,
		down ? full : 0,
		down ? 0 : gone,
		down ? gone : 0
	);
	g.addColorStop(0, ink.scrim);
	g.addColorStop(1, ink.clear);
	ctx.fillStyle = g;
	// A gradient holds its end colours past its ends: fill out to the near edge.
	const from = gone > full ? 0 : gone;
	const to = gone > full ? gone : down ? m.height : m.width;
	if (down) ctx.fillRect(0, from, m.width, to - from);
	else ctx.fillRect(from, 0, to - from, m.height);
}

/**
 * The map edge to edge, quietened towards the text: the captions at the head, the
 * ribbon and figures at the foot, and a column of figures at the side. No boxes.
 */
function ground(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	map: CanvasImageSource
): void {
	ctx.drawImage(map, 0, 0, m.width, m.height);
	// Both styles are too faint for roads and water once shrunk to a phone: laid over
	// itself the map gains contrast, lighter on dark ground, deeper on bright.
	ctx.save();
	ctx.globalCompositeOperation = m.ground === 'night' ? 'screen' : 'multiply';
	ctx.globalAlpha = m.ground === 'night' ? 1 : 0.6;
	ctx.drawImage(map, 0, 0, m.width, m.height);
	ctx.restore();
	const head = Math.max(...m.captions.map((c) => c.y));
	shade(ctx, m, ink, 'y', head - 20, head + FADE);
	const [hero] = m.figures;
	const foot = m.ribbon?.y ?? (m.calendar?.length ? m.clip!.y + m.clip!.h : hero?.y - hero?.size);
	if (foot) shade(ctx, m, ink, 'y', foot + 40, foot - FADE);
	const column = m.figures.filter((f) => f.align === 'right');
	if (column.length) shade(ctx, m, ink, 'x', 760, 760 - 2 * FADE);
}

/** The ground, or the map with its shades; a sticker's has round corners. */
function backdrop(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	map: CanvasImageSource | null
): void {
	ctx.clearRect(0, 0, m.width, m.height);
	if (m.bare) return;
	ctx.save();
	if (m.format === 'sticker') {
		ctx.beginPath();
		ctx.roundRect(0, 0, m.width, m.height, 56);
		ctx.clip();
	}
	if (map) ground(ctx, m, ink, map);
	else {
		const shade = ctx.createRadialGradient(
			m.width / 2,
			m.height * 0.34,
			0,
			m.width / 2,
			m.height * 0.34,
			m.height * 0.75
		);
		shade.addColorStop(0, ink.lift);
		shade.addColorStop(1, ink.ground);
		ctx.fillStyle = shade;
		ctx.fillRect(0, 0, m.width, m.height);
	}
	ctx.restore();
}

/** A sticker without a map carries its mark alone. */
function creditOf(m: PictureModel, map: CanvasImageSource | null): string | null {
	if (map) return FULL_CREDIT;
	return m.format === 'sticker' ? null : DATA_CREDIT;
}

export function writeCaption(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	c: Caption,
	ink: Ink,
	family: string,
	outline: Outline = null,
	/** For a headline. */
	shrink = 1
): void {
	ctx.textAlign = c.align;
	ctx.fillStyle = c.strong ? ink.text : ink.muted;
	const weight = c.headline ? 800 : c.strong ? (m.format === 'sticker' ? 600 : 700) : 500;
	const size = c.headline ? c.size * shrink : c.size;
	ctx.font = font(family, weight, size);
	if (c.whole) {
		const wide = ctx.measureText(c.parts[0]).width;
		if (wide > c.room) ctx.font = font(family, weight, (size * c.room) / wide);
	}
	const text = c.headline || c.whole ? c.parts[0] : fitted(ctx, c.parts, c.join, c.room);
	write(ctx, text, c.x, c.y, outline);
}

/** Figures (from the `first` on), captions, the mark and the credit. */
function words(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	map: CanvasImageSource | null,
	first = 0
): void {
	const outline = m.bare ? ink.outline : null;
	ctx.save();
	if (outline) {
		ctx.shadowColor = ink.halo;
		ctx.shadowBlur = 14;
		ctx.shadowOffsetY = 2;
	}
	for (const f of m.figures.slice(first)) figure(ctx, f, ink, family, roomOf(m, f), outline);
	// A name on two lines shrinks as one, to what its wider line needs.
	let shrink = 1;
	for (const c of m.captions.filter((c) => c.headline)) {
		ctx.font = font(family, 800, c.size);
		shrink = Math.min(shrink, c.room / ctx.measureText(c.parts[0]).width);
	}
	for (const c of m.captions) writeCaption(ctx, m, c, ink, family, outline, shrink);
	mark(ctx, m, ink, family, logo, outline);
	const credit = creditOf(m, map);
	if (credit) {
		ctx.textAlign = m.credit.align;
		ctx.fillStyle = ink.muted;
		ctx.font = font(family, 500, m.credit.size);
		const wide = ctx.measureText(credit).width;
		const room = m.credit.x - 16;
		if (wide > room) ctx.font = font(family, 500, (m.credit.size * room) / wide);
		ctx.fillText(credit, m.credit.x, m.credit.y);
	}
	ctx.restore();
}

/** The width a figure may take. */
function roomOf(m: PictureModel, f: Figure): number {
	const wide = Math.max(1, m.figures.length - 1);
	if (m.format === 'square') return f.align === 'center' ? 600 / wide - 16 : 330;
	return f.hero ? 940 : 960 / wide - 24;
}

/** The large figure reading `counted` in place of its value (video frames, which have a ground). */
export function countingFigure(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	family: string,
	counted: string
): void {
	const hero = m.figures[0];
	if (hero) figure(ctx, hero, ink, family, roomOf(m, hero), null, counted);
}

export function drawPicture(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	map: CanvasImageSource | null = null
): void {
	backdrop(ctx, m, ink, map);
	ctx.textBaseline = 'alphabetic';
	if (m.web) web(ctx, m, ink);
	else track(ctx, m, ink, !!map);
	if (m.ribbon) ribbon(ctx, m.ribbon, ink);
	for (const d of m.calendar ?? []) calendarCell(ctx, d, ink);
	words(ctx, m, ink, family, logo, map);
}

/** What a video's frames share: everything but the line, the ribbon's fill and the large figure. */
export function drawStill(
	ctx: CanvasRenderingContext2D,
	m: PictureModel,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	map: CanvasImageSource | null
): void {
	backdrop(ctx, m, ink, map);
	ctx.textBaseline = 'alphabetic';
	// The ribbon's foot, which its fill then runs along.
	if (m.ribbon) ribbon(ctx, { ...m.ribbon, speed: [], height: [] }, ink);
	words(ctx, m, ink, family, logo, map, 1);
}
