/**
 * countWays off the main thread for the review's map: a count over ten years of
 * ways takes longer than a frame on a phone, at every settled zoom.
 */
import { countWays, type Way } from './reviewTrack';

export interface CountRequest {
	id: number;
	cell: number;
	/** Absent: the ways sent before. */
	ways?: readonly Way[];
}

export interface CountResult {
	id: number;
	levels: Way[][];
}

let held: readonly Way[] = [];

self.onmessage = ({ data }: MessageEvent<CountRequest>) => {
	if (data.ways) held = data.ways;
	const result: CountResult = { id: data.id, levels: countWays(held, data.cell) };
	self.postMessage(result);
};
