/**
 * The Heatmap overlay (heatLayer.ts): renders one map tile off the main thread. A tile is the
 * 512 px block of the same (z, x, y) on the global grid, read with a margin of
 * a few pixels (capped crossings, line width, blur reach over the edge, so tile
 * edges do not show). Colours: each tile has its own log scale up to the top
 * count of the 5 x 5 blocks around it (heatColor.ts entriesFromTop), and a
 * pixel blends the maps of the four nearest tile centres. A block's part in
 * those scales is its top count ('top'), computed once. A tile goes to the
 * map's tile loader as an ImageBitmap of its pixels: a PNG was encoded here and
 * decoded again by the map, its largest cost.
 */
import {
	blendEntries,
	blurFrac,
	capCrossings,
	colorizeIndex,
	dilate,
	tileMargin,
	topCount,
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
	| { type: 'top'; id: number; block: ArrayBuffer | null };

export type WorkerResult =
	| { id: number; type: 'tile'; image: ImageBitmap | null }
	| { id: number; type: 'top'; top: number | null }
	| { id: number; error: string };

async function inflate(buf: ArrayBuffer): Promise<Uint16Array> {
	const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint16Array(await new Response(stream).arrayBuffer());
}

async function tile(r: Extract<WorkerRequest, { type: 'tile' }>): Promise<WorkerResult> {
	if (!r.window) return { id: r.id, type: 'tile', image: null };
	const m = r.margin ?? tileMargin(r.kernel, r.width);
	const W = B + 2 * m;
	const win = Float32Array.from(await inflate(r.window));
	if (win.length !== W * W) throw new Error(`window of ${win.length} counts, expected ${W * W}`);
	if (!win.some((v) => v > 0)) return { id: r.id, type: 'tile', image: null };
	const p = dilate(capCrossings(win, W, W), W, W, r.width);
	const q = blurFrac(blendEntries(p, W, m, B, r.maps), W, W, r.kernel);
	const crop = new Float32Array(B * B);
	for (let y = 0; y < B; y++) crop.set(q.subarray((y + m) * W + m, (y + m) * W + m + B), y * B);
	const image = await createImageBitmap(new ImageData(colorizeIndex(crop, r.ramp), B, B));
	return { id: r.id, type: 'tile', image };
}

/** A block's top count after the crossing cap; null off the world. */
async function top(r: Extract<WorkerRequest, { type: 'top' }>): Promise<WorkerResult> {
	if (!r.block) return { id: r.id, type: 'top', top: null };
	return { id: r.id, type: 'top', top: topCount(await inflate(r.block), B, B) };
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
	let result: WorkerResult;
	try {
		result = e.data.type === 'tile' ? await tile(e.data) : await top(e.data);
	} catch (err) {
		result = { id: e.data.id, error: err instanceof Error ? err.message : String(err) };
	}
	(self as unknown as Worker).postMessage(
		result,
		'image' in result && result.image ? [result.image] : []
	);
};
