/**
 * The Heatmap overlay (heatLayer.ts): renders one map tile off the main thread. A tile is the
 * 512 px block of the same (z, x, y) on the global grid, read with a margin of
 * a few pixels (capped crossings, line width, blur reach over the edge, so tile
 * edges do not show). Colours: each tile has its own log scale up to the top
 * count of the 5 x 5 blocks around it (heatColor.ts entriesFromHist), and a
 * pixel blends the maps of the four nearest tile centres. A block's part in
 * those scales is its histogram ('hist'), computed once. Tiles are PNGs for the
 * map's tile loader.
 */
import {
	addToHist,
	blendEntries,
	blurFrac,
	capCrossings,
	colorizeIndex,
	dilate,
	tileMargin,
	type Ramp
} from './heatColor';

/** Block edge in pixels; the tile size. */
const B = 512;

export type WorkerRequest =
	| {
			type: 'tile';
			id: number;
			/** The tile's counts with a margin of tileMargin(kernel, width) px on every side (deflated uint16), null off the world. */
			window: ArrayBuffer | null;
			/** The colormaps of the 3 x 3 tiles around, row-major. */
			maps: Uint16Array[];
			kernel: number;
			width: number;
			ramp: Ramp;
			/** The window's margin when it is not tileMargin(kernel, width): 0 for a preview from a plain block. */
			margin?: number;
	  }
	| { type: 'hist'; id: number; block: ArrayBuffer | null; width: number };

export type WorkerResult =
	| { id: number; type: 'tile'; png: ArrayBuffer | null }
	| { id: number; type: 'hist'; hist: Uint32Array }
	| { id: number; error: string };

async function inflate(buf: ArrayBuffer): Promise<Uint16Array> {
	const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint16Array(await new Response(stream).arrayBuffer());
}

async function tile(r: Extract<WorkerRequest, { type: 'tile' }>): Promise<WorkerResult> {
	if (!r.window) return { id: r.id, type: 'tile', png: null };
	const m = r.margin ?? tileMargin(r.kernel, r.width);
	const W = B + 2 * m;
	const win = Float32Array.from(await inflate(r.window));
	if (win.length !== W * W) throw new Error(`window of ${win.length} counts, expected ${W * W}`);
	if (!win.some((v) => v > 0)) return { id: r.id, type: 'tile', png: null };
	const p = dilate(capCrossings(win, W, W), W, W, r.width);
	const q = blurFrac(blendEntries(p, W, m, B, r.maps), W, W, r.kernel);
	const crop = new Float32Array(B * B);
	for (let y = 0; y < B; y++) crop.set(q.subarray((y + m) * W + m, (y + m) * W + m + B), y * B);
	const oc = new OffscreenCanvas(B, B);
	const ctx = oc.getContext('2d');
	if (!ctx) throw new Error('no 2d context');
	ctx.putImageData(new ImageData(colorizeIndex(crop, r.ramp), B, B), 0, 0);
	const png = await (await oc.convertToBlob({ type: 'image/png' })).arrayBuffer();
	return { id: r.id, type: 'tile', png };
}

/** The histogram of a block's counts after the crossing cap and line width (before the blur), on its own. */
async function hist(r: Extract<WorkerRequest, { type: 'hist' }>): Promise<WorkerResult> {
	if (!r.block) return { id: r.id, type: 'hist', hist: new Uint32Array(0) };
	const counts = Float32Array.from(await inflate(r.block));
	const h: number[] = [];
	addToHist(h, dilate(capCrossings(counts, B, B), B, B, r.width));
	return { id: r.id, type: 'hist', hist: Uint32Array.from(h) };
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
	let result: WorkerResult;
	try {
		result = e.data.type === 'tile' ? await tile(e.data) : await hist(e.data);
	} catch (err) {
		result = { id: e.data.id, error: err instanceof Error ? err.message : String(err) };
	}
	(self as unknown as Worker).postMessage(
		result,
		'png' in result && result.png ? [result.png] : []
	);
};
