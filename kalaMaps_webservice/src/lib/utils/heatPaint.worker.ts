/**
 * /statistics/heat: renders one map tile off the main thread. A tile is the
 * 512 px block of the same (z, x, y) on the global grid, processed together
 * with a margin from its 8 neighbours (capped crossings, line width, blur) so
 * tile edges do not show, then coloured with a colormap shared by every tile
 * of the zoom and encoded as a PNG for the map's tile loader. The colormap is
 * built from a reference set of blocks ('ref'), since a per-tile CDF would
 * show every tile edge.
 */
import {
	addToHist,
	blurFrac,
	capCrossings,
	colorizeWith,
	dilate,
	entriesFromHist,
	type Ramp
} from './heatColor';

/** Block edge in pixels; the tile size. */
const B = 512;

/** The 3 x 3 blocks around the centre, row-major (dy -1..1, dx -1..1): deflated uint16 counts or null. */
type Blocks = (ArrayBuffer | null)[];

export type WorkerRequest =
	| {
			type: 'tile';
			id: number;
			blocks: Blocks;
			kernel: number;
			width: number;
			ramp: Ramp;
			/** The zoom's shared colormap; null = this tile's own. */
			entry: Uint16Array | null;
	  }
	| { type: 'ref'; id: number; blocks: Blocks; kernel: number; width: number };

export type WorkerResult =
	| { id: number; type: 'tile'; png: ArrayBuffer | null }
	| { id: number; type: 'ref'; entry: Uint16Array; n: number; maxCount: number }
	| { id: number; error: string };

async function inflate(buf: ArrayBuffer): Promise<Uint16Array> {
	const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint16Array(await new Response(stream).arrayBuffer());
}

/** Margin the blur and line width reach into the neighbours. */
function margin(kernel: number, width: number): number {
	return Math.min(64, Math.ceil(width) + Math.ceil(kernel) + 1);
}

/** The centre block in a window with a margin m, the neighbours' counts around it. */
function compose(blocks: (Uint16Array | null)[], m: number): Float32Array {
	const W = B + 2 * m;
	const out = new Float32Array(W * W);
	for (let j = 0; j < 3; j++) {
		for (let i = 0; i < 3; i++) {
			const d = blocks[j * 3 + i];
			if (!d) continue;
			const ox = (i - 1) * B + m;
			const oy = (j - 1) * B + m;
			const x0 = Math.max(0, -ox);
			const x1 = Math.min(B, W - ox);
			for (let y = Math.max(0, -oy); y < Math.min(B, W - oy); y++) {
				const row = (y + oy) * W + ox;
				for (let x = x0; x < x1; x++) out[row + x] = d[y * B + x];
			}
		}
	}
	return out;
}

/** Capped, widened and blurred, cropped back to the centre block. */
function process(blocks: (Uint16Array | null)[], kernel: number, width: number): Float32Array {
	const m = margin(kernel, width);
	const W = B + 2 * m;
	const win = blurFrac(dilate(capCrossings(compose(blocks, m), W, W), W, W, width), W, W, kernel);
	const out = new Float32Array(B * B);
	for (let y = 0; y < B; y++) out.set(win.subarray((y + m) * W + m, (y + m) * W + m + B), y * B);
	return out;
}

async function inflateAll(blocks: Blocks): Promise<(Uint16Array | null)[]> {
	return Promise.all(blocks.map((b) => (b ? inflate(b) : null)));
}

async function tile(r: Extract<WorkerRequest, { type: 'tile' }>): Promise<WorkerResult> {
	const blocks = await inflateAll(r.blocks);
	const centre = blocks[4];
	if (!centre || !centre.some((v) => v > 0)) return { id: r.id, type: 'tile', png: null };
	const counts = process(blocks, r.kernel, r.width);
	let entry = r.entry;
	if (!entry) {
		const hist: number[] = [];
		entry = entriesFromHist(hist, addToHist(hist, counts));
	}
	const oc = new OffscreenCanvas(B, B);
	const ctx = oc.getContext('2d');
	if (!ctx) throw new Error('no 2d context');
	ctx.putImageData(new ImageData(colorizeWith(counts, r.ramp, entry), B, B), 0, 0);
	const png = await (await oc.convertToBlob({ type: 'image/png' })).arrayBuffer();
	return { id: r.id, type: 'tile', png };
}

async function ref(r: Extract<WorkerRequest, { type: 'ref' }>): Promise<WorkerResult> {
	const all = await inflateAll(r.blocks);
	const hist: number[] = [];
	let n = 0;
	let maxCount = 0;
	// Each block on its own: the margin of the others is not needed for a distribution.
	for (const d of all) {
		if (!d) continue;
		const counts = process([null, null, null, null, d, null, null, null, null], r.kernel, r.width);
		n += addToHist(hist, counts);
		for (let i = 0; i < counts.length; i++) if (counts[i] > maxCount) maxCount = counts[i];
	}
	return { id: r.id, type: 'ref', entry: entriesFromHist(hist, n), n, maxCount };
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
	let result: WorkerResult;
	try {
		result = e.data.type === 'tile' ? await tile(e.data) : await ref(e.data);
	} catch (err) {
		result = { id: e.data.id, error: err instanceof Error ? err.message : String(err) };
	}
	(self as unknown as Worker).postMessage(
		result,
		'png' in result && result.png ? [result.png] : []
	);
};
