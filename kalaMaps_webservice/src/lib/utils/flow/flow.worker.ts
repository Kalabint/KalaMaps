/** Walks and packs off the main thread: a street view takes far longer than a frame. */
import { buildStreams, packStreams, type FlowCell, type WalkOptions } from './streams';

export interface FlowJob {
	id: number;
	cells: FlowCell[];
	walk: WalkOptions;
	mPerPx: number;
}

self.onmessage = (e: MessageEvent<FlowJob>) => {
	const { id, cells, walk, mPerPx } = e.data;
	const tiers = packStreams(buildStreams(cells, walk), mPerPx);
	self.postMessage(
		{ id, tiers },
		{
			transfer: tiers.flatMap((t) => [
				t.startIndices.buffer,
				t.positions.buffer,
				t.colors.buffer,
				t.times.buffer
			])
		}
	);
};
