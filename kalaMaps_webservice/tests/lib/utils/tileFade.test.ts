import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MVTLayer } from '@deck.gl/geo-layers';
import { FadeMVTLayer, TileFadeExtension, newFade, type Fade } from '$lib/utils/tileFade';
import { FADE } from '$lib/utils/fade';

let now = 0;
let frames: (() => void)[] = [];
let reads: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	now = 1000;
	frames = [];
	reads = vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The next animation frame, which starts the fades that drew. */
const nextFrame = () => frames.splice(0).forEach((f) => f());

/** One draw of a sublayer with this fade: the alpha set, and whether it asked for a frame. */
function draw(fade: Fade | null): { alpha: number; redraw: boolean } {
	let alpha = NaN;
	let redraw = false;
	TileFadeExtension.prototype.draw.call(
		{
			props: { tileFade: fade },
			setNeedsRedraw: () => (redraw = true),
			setShaderModuleProps: (p: { tileFade: { alpha: number } }) => (alpha = p.tileFade.alpha)
		} as never
	);
	return { alpha, redraw };
}

/** A fade drawn once, started, and drawn again after its end and its tail. */
function settled(): Fade {
	const fade = newFade();
	draw(fade);
	nextFrame();
	now += FADE.ms + 100;
	draw(fade);
	return fade;
}

describe('TileFadeExtension.draw', () => {
	it('fades in from the frame after the first draw, and asks for frames through the tail', () => {
		const fade = newFade();
		expect(draw(fade)).toEqual({ alpha: 0, redraw: true });
		nextFrame();
		now += FADE.ms / 4;
		expect(draw(fade)).toEqual({ alpha: 0.25, redraw: true });
		now += 0.75 * FADE.ms + 10; // over, inside the tail
		expect(draw(fade)).toEqual({ alpha: 1, redraw: true });
		now += FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
	});

	it('reads no clock once the fade is over', () => {
		const fade = settled();
		reads.mockClear();
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		expect(reads).not.toHaveBeenCalled();
	});

	it('fades out towards a `gone` set after settling', () => {
		const fade = settled();
		fade.gone = now + 2 * FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		now += 1.5 * FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 0.5, redraw: true });
		now += FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 0, redraw: false });
		// Shown again in its own right.
		fade.gone = 0;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
	});

	it('runs the fade again on a restart after settling', () => {
		const fade = settled();
		fade.restart();
		expect(draw(fade)).toEqual({ alpha: 0, redraw: true });
		nextFrame();
		now += FADE.ms / 2;
		expect(draw(fade)).toEqual({ alpha: 0.5, redraw: true });
	});

	it('draws a layer without a fade in full, without the clock', () => {
		reads.mockClear();
		expect(draw(null)).toEqual({ alpha: 1, redraw: false });
		expect(reads).not.toHaveBeenCalled();
	});
});

describe('FadeMVTLayer.filterSubLayer', () => {
	let visible: boolean;
	beforeEach(() => {
		visible = true;
		vi.spyOn(MVTLayer.prototype, 'filterSubLayer').mockImplementation(() => visible);
	});

	/** Whether the sublayer drawing with `tileFade` on this tile is drawn. */
	const drawn = (tile: object, tileFade: Fade) =>
		FadeMVTLayer.prototype.filterSubLayer.call(
			{} as never,
			{ layer: { props: { tile, tileFade } } } as never
		);

	it('reads no clock for a settled tile, in view or not', () => {
		const fade = settled();
		const tile = { fade };
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(true);
		visible = false;
		expect(drawn(tile, fade)).toBe(false);
		expect(reads).not.toHaveBeenCalled();
	});

	it('draws a held tile until heldUntil, fading towards it, then reads no clock', () => {
		const fade = settled();
		const until = now + 2 * FADE.ms;
		const tile = { fade, heldUntil: until };
		visible = false;
		expect(drawn(tile, fade)).toBe(true);
		expect(fade.gone).toBe(until);
		now = until;
		expect(drawn(tile, fade)).toBe(false);
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(false);
		expect(reads).not.toHaveBeenCalled();
		// Held again: asked about the clock again.
		tile.heldUntil = now + FADE.ms;
		expect(drawn(tile, fade)).toBe(true);
	});

	it('does not fade out a held tile that is shown in its own right', () => {
		const fade = settled();
		const tile = { fade, heldUntil: now + 2 * FADE.ms };
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(true);
		expect(fade.gone).toBe(0);
		expect(reads).not.toHaveBeenCalled();
	});

	it('draws content underneath until underUntil, only where the tile is in view', () => {
		const old = settled();
		const fade = newFade();
		const tile = { fade, under: [], underUntil: now + FADE.ms };
		expect(drawn(tile, old)).toBe(true);
		visible = false;
		expect(drawn(tile, old)).toBe(false);
		visible = true;
		now += FADE.ms;
		expect(drawn(tile, old)).toBe(false);
		// The tile's own content is not content underneath.
		expect(drawn(tile, fade)).toBe(true);
	});
});
