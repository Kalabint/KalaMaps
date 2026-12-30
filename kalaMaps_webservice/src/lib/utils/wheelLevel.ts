/**
 * A wheel zoom goes through tile levels it does not stop at. Asked for, their tiles cost a
 * request, a parse and an upload each, for a few pictures. A tile that a drawn one stands in
 * for can wait until the wheel rests.
 */
import type * as maplibregl from 'maplibre-gl';

export type WheelMap = Pick<maplibregl.Map, 'getZoom' | 'on' | 'off' | 'scrollZoom'>;

/** Notches closer together than this are a turning wheel. */
const TURN_MS = 200;
/** A turning wheel without a notch for this long has come to rest. */
const REST_MS = 150;

interface Notches {
	last: number;
	gap: number;
	hear: () => void;
	users: number;
}
const notches = new WeakMap<WheelMap, Notches>();

/**
 * Listens to the wheel's notches on this map until the answer is called. Without a watcher no
 * wheel counts as turning.
 */
export function watchWheel(map: WheelMap): () => void {
	let seen = notches.get(map);
	if (!seen) {
		const n: Notches = {
			last: -Infinity,
			gap: Infinity,
			users: 0,
			hear: () => {
				const now = performance.now();
				n.gap = now - n.last;
				n.last = now;
			}
		};
		notches.set(map, (seen = n));
		map.on('wheel', n.hear);
	}
	const n = seen;
	n.users++;
	let left = false;
	return () => {
		if (left) return;
		left = true;
		if (--n.users) return;
		map.off('wheel', n.hear);
		notches.delete(map);
	};
}

/** Where the wheel zoom is going; MapLibre has no public call for it. */
const heading = (map: WheelMap): number | undefined =>
	(map.scrollZoom as unknown as { _targetZoom?: number } | undefined)?._targetZoom;

/**
 * Settles for a tile asked for now: true once it is wanted, false once the zoom has left the
 * level it was asked in or `signal` aborts. True at once without a wheel zoom, and for a single
 * notch as it gets to its level.
 */
export function levelStays(map: WheelMap, signal?: AbortSignal): Promise<boolean> {
	// As deck.gl picks the level of its tiles.
	const at = Math.round(map.getZoom());
	/** How long a turning wheel still has to be quiet; 0 or less: it rests. */
	const turning = () => {
		const n = notches.get(map);
		return n && n.gap < TURN_MS ? n.last + REST_MS - performance.now() : 0;
	};
	const passing = () => {
		const to = heading(map);
		return to !== undefined && (Math.round(to) !== at || turning() > 0);
	};
	if (!passing()) return Promise.resolve(true);
	return new Promise((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const done = (stays: boolean) => {
			clearTimeout(timer);
			map.off('move', check);
			map.off('moveend', check);
			signal?.removeEventListener('abort', stop);
			resolve(stays);
		};
		const check = () => {
			clearTimeout(timer);
			if (Math.round(map.getZoom()) !== at) return done(false);
			if (!passing()) return done(true);
			// The zoom can end before the wheel has rested, and then no move follows.
			if (turning() > 0) timer = setTimeout(check, turning() + 1);
		};
		const stop = () => done(false);
		map.on('move', check);
		map.on('moveend', check);
		signal?.addEventListener('abort', stop);
		if (signal?.aborted) stop();
		else check();
	});
}

/**
 * For a tile MapLibre asks for: settles once the zoom has come to a level, or `signal` aborts,
 * which it does for the tiles of levels passed on the way. Rejects then.
 */
export async function wheelRests(map: WheelMap, signal: AbortSignal): Promise<void> {
	while (!(await levelStays(map, signal)) && !signal.aborted);
	signal.throwIfAborted();
}
