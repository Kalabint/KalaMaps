/**
 * The picture moving: one frame per moment over the layout of the PictureModel.
 * What stays is drawn once, the line is added to layers of its own, and the last
 * frame is drawPicture's.
 */
import {
	countingFigure,
	disc,
	drawPicture,
	drawStill,
	font,
	marks,
	path,
	rgb,
	ribbon,
	rimWidth,
	speedStrokes,
	type Ink
} from './draw';
import type { LinePoint, PictureModel } from './model';
import { countUp, GROW_S, reachedAt, type Timeline } from './timeline';

/** The speed at the head fades out over the last of the growing, seconds. */
const FADE_S = 0.3;

export type Paint = (ctx: CanvasRenderingContext2D, seconds: number) => void;

/**
 * The video is 720 px across: with the CPU slowed fourfold, 1080 recorded under half
 * of the 30 frames a second.
 */
export const VIDEO_SCALE = 2 / 3;

/** Sizes `canvas` for a frame; what is painted on it stays in the picture's own pixels. */
export function frameCanvas(canvas: HTMLCanvasElement, m: PictureModel): CanvasRenderingContext2D {
	canvas.width = Math.round(m.width * VIDEO_SCALE);
	canvas.height = Math.round(m.height * VIDEO_SCALE);
	const ctx = canvas.getContext('2d')!;
	ctx.setTransform(VIDEO_SCALE, 0, 0, VIDEO_SCALE, 0, 0);
	return ctx;
}

export function layer(m: PictureModel): CanvasRenderingContext2D {
	const ctx = frameCanvas(document.createElement('canvas'), m);
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.textBaseline = 'alphabetic';
	return ctx;
}

/** Where the head is between two points, by the way driven. */
function between(a: LinePoint, b: LinePoint, way: number): LinePoint {
	const f = (way - a.way!) / (b.way! - a.way!);
	return {
		x: a.x + (b.x - a.x) * f,
		y: a.y + (b.y - a.y) * f,
		kmh: a.kmh + (b.kmh - a.kmh) * f,
		way
	};
}

export function pictureFilm(
	m: PictureModel,
	timeline: Timeline,
	ink: Ink,
	family: string,
	logo: CanvasImageSource | null,
	map: CanvasImageSource | null
): Paint {
	const onMap = !!map;
	const still = layer(m);
	drawStill(still, m, ink, family, logo, map);
	const last = layer(m);
	drawPicture(last, m, ink, family, logo, map);
	const rim = layer(m);
	const line = layer(m);
	line.lineWidth = m.lineWidth;
	const fill = layer(m);
	if (m.ribbon) ribbon(fill, m.ribbon, ink);

	/** Per run, the points already on the layers. */
	const drawn = m.runs.map(() => 1);
	let top = Infinity;
	for (const run of m.runs) for (const p of run) top = Math.min(top, p.y);
	// A column of figures stands to the right of the track.
	const right = m.figures.some((f) => f.align === 'right') ? 700 : m.width - 24;

	/** The casing, its alpha set afresh so that pieces added later do not pile up. */
	function casing(ctx: CanvasRenderingContext2D, piece: LinePoint[], fresh: boolean): void {
		ctx.lineWidth = rimWidth(m);
		path(ctx, [piece]);
		if (fresh) {
			ctx.globalCompositeOperation = 'destination-out';
			ctx.strokeStyle = ink.text;
			ctx.stroke();
			ctx.globalCompositeOperation = 'source-over';
		}
		ctx.strokeStyle = ink.rim;
		ctx.stroke();
		if (onMap) ctx.stroke();
	}

	/** Adds what is newly reached to the layers; returns the piece up to the head. */
	function grow(way: number): { piece: LinePoint[] | null; head: LinePoint | null } {
		let piece: LinePoint[] | null = null;
		let head: LinePoint | null = null;
		m.runs.forEach((run, k) => {
			if (run[0].way! > way) return;
			let i = drawn[k];
			while (i < run.length && run[i].way! <= way) i++;
			if (i > drawn[k]) {
				const added = run.slice(drawn[k] - 1, i);
				casing(rim, added, true);
				speedStrokes(line, [added]);
				drawn[k] = i;
			}
			const a = run[i - 1];
			head = a;
			piece = null;
			if (i < run.length && way > a.way!) {
				head = between(a, run[i], way);
				piece = [a, head];
			}
		});
		return { piece, head };
	}

	/** The speed's side of the head; it changes over with room to spare, not at one height. */
	let above = true;
	function speed(ctx: CanvasRenderingContext2D, head: LinePoint, kmh: number, alpha: number): void {
		const value = String(Math.round(kmh));
		const big = m.format === 'story' ? 72 : 56;
		ctx.save();
		ctx.globalAlpha = alpha;
		ctx.textAlign = 'left';
		ctx.font = font(family, 700, big);
		const wide = ctx.measureText(value).width;
		ctx.font = font(family, 600, big * 0.46);
		const gap = big * 0.1;
		const width = wide + gap + ctx.measureText('km/h').width;
		const x = Math.max(24, Math.min(right - width, head.x - width / 2));
		// Above the head; below it at the line's top, where the captions are near.
		above = head.y - top > (above ? big * 0.6 : big * 1.2);
		const y = above ? head.y - m.lineWidth - 22 : head.y + m.lineWidth + 18 + big * 0.74;
		ctx.strokeStyle = ink.ground;
		ctx.lineWidth = 12;
		ctx.lineJoin = 'round';
		ctx.strokeText('km/h', x + wide + gap, y);
		ctx.fillStyle = ink.muted;
		ctx.fillText('km/h', x + wide + gap, y);
		ctx.font = font(family, 700, big);
		ctx.strokeText(value, x, y);
		ctx.fillStyle = ink.text;
		ctx.fillText(value, x, y);
		ctx.restore();
	}

	const put = (ctx: CanvasRenderingContext2D, from: CanvasRenderingContext2D) =>
		ctx.drawImage(from.canvas, 0, 0, m.width, m.height);

	let shown = -Infinity;
	return (ctx, seconds) => {
		const now = seconds < GROW_S ? reachedAt(timeline, seconds) : null;
		if (!now) {
			put(ctx, last);
			return;
		}
		// Asked for an earlier moment: the layers start over.
		if (now.way < shown) {
			rim.clearRect(0, 0, m.width, m.height);
			line.clearRect(0, 0, m.width, m.height);
			drawn.fill(1);
		}
		shown = now.way;

		put(ctx, still);
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		ctx.textBaseline = 'alphabetic';
		const { piece, head } = grow(now.way);
		// Under the layers' colours, so the head's casing does not cut the line behind it.
		if (piece) casing(ctx, piece, false);
		put(ctx, rim);
		put(ctx, line);
		if (piece) {
			ctx.lineWidth = m.lineWidth;
			speedStrokes(ctx, [piece]);
		}

		if (m.ribbon && now.share > 0) {
			ctx.save();
			ctx.beginPath();
			ctx.rect(0, m.ribbon.y - 10, m.ribbon.x + m.ribbon.w * now.share + 3, m.ribbon.h + 20);
			ctx.clip();
			put(ctx, fill);
			ctx.restore();
		}

		const stops = m.stops.filter((s) => s.way! <= now.way);
		marks(ctx, { ...m, stops, end: null }, ink);
		if (m.figures[0]) {
			countingFigure(ctx, m, ink, family, countUp(m.figures[0].value, now.share));
		}
		if (!head) return;
		disc(ctx, head, m.lineWidth * 1.15, ink.text);
		disc(ctx, head, m.lineWidth * 0.72, rgb(now.kmh ?? head.kmh));
		if (now.kmh !== null) {
			speed(ctx, head, now.kmh, Math.min(1, (GROW_S - seconds) / FADE_S));
		}
	};
}
