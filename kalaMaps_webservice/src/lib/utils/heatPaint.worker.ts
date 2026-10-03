/**
 * /statistics/heat: composes the cached blocks into one raster, blurs,
 * normalizes and colours it off the main thread, and hands back an
 * ImageBitmap (transferred, not copied) so the main thread only draws it. Done
 * inline, a 6.55 MP composite (5 x 5 blocks) took ~0.4 s per landing block and
 * froze panning.
 */
import { blurFrac, capCrossings, colorize, dilate, type Ramp } from './heatColor';

export interface PaintRequest {
	id: number;
	w: number;
	h: number;
	/** Block edge in pixels. */
	block: number;
	/** Each block's deflated line counts (uint16 LE) and its offset in the composite. */
	blocks: { ox: number; oy: number; data: ArrayBuffer }[];
	kernel: number;
	/** Line half-width, px: max filter before the blur. */
	width: number;
	ramp: Ramp;
	/** The window the CDF is built over (the visible blocks), in composite pixels. */
	cdf: { x0: number; y0: number; w: number; h: number };
}

export interface PaintResult {
	id: number;
	bitmap: ImageBitmap;
	pixels: number;
	maxCount: number;
}

async function inflate(buf: ArrayBuffer): Promise<Uint16Array> {
	const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint16Array(await new Response(stream).arrayBuffer());
}

self.onmessage = async (e: MessageEvent<PaintRequest>) => {
	const { id, w, h, block, blocks, kernel, width, ramp, cdf } = e.data;
	const counts = new Float32Array(w * h);
	const inflated = await Promise.all(blocks.map((b) => inflate(b.data)));
	for (let k = 0; k < blocks.length; k++) {
		const { ox, oy } = blocks[k];
		const data = inflated[k];
		const x0 = Math.max(0, ox);
		const x1 = Math.min(w, ox + block);
		for (let y = Math.max(0, oy); y < Math.min(h, oy + block); y++) {
			const row = (y - oy) * block - ox;
			for (let x = x0; x < x1; x++) counts[y * w + x] = data[row + x];
		}
	}
	const out = colorize(
		blurFrac(dilate(capCrossings(counts, w, h), w, h, width), w, h, kernel),
		w,
		h,
		ramp,
		cdf
	);
	const oc = new OffscreenCanvas(w, h);
	oc.getContext('2d')!.putImageData(new ImageData(out.rgba, w, h), 0, 0);
	const bitmap = oc.transferToImageBitmap();
	const result: PaintResult = { id, bitmap, pixels: out.pixels, maxCount: out.maxCount };
	(self as unknown as Worker).postMessage(result, [bitmap]);
};
