/**
 * The one store in front of the track tiles (/api/v1/mvt) for the track points (trackPoints.ts) and
 * the fog of war (fogLayer.ts): a URL is asked of the server once however many want it, so that
 * neither waits for a request of its own.
 */
import { writable } from 'svelte/store';

/**
 * Counted up when more of the history is in the database (DemoData.svelte). The maps put it into
 * their tile URLs, so that nothing kept under an address answers for it: not this store, not the
 * browser's cache, not the tiles a layer holds.
 */
export const tileRevision = writable(0);

/** Bytes of recent tiles that are kept, least recently used out first. */
const KEPT_BYTES = 32 * 2 ** 20;
/** As long as the server lets the browser keep a tile (its max-age); an empty answer too. */
const KEPT_MS = 3_600_000;

/**
 * The tile's bytes, a copy for each caller: workers take buffers over. An empty answer (204) is an
 * empty buffer; a failed one throws with the HTTP `status`. The request is dropped once every
 * caller's signal has aborted.
 */
export type TrackTiles = (
	url: string,
	signal?: AbortSignal,
	priority?: 'low'
) => Promise<ArrayBuffer>;

interface Request {
	answer: Promise<ArrayBuffer>;
	stop: AbortController;
	/** Callers that still want the answer. */
	wanting: number;
}

export function createTrackTiles(keptBytes = KEPT_BYTES): TrackTiles {
	/** In the order of use, the oldest first. */
	const kept = new Map<string, { bytes: ArrayBuffer; until: number }>();
	const running = new Map<string, Request>();
	let size = 0;
	// The URL counts too, or empty tiles would be kept without end.
	const cost = (url: string, bytes: ArrayBuffer) => bytes.byteLength + 2 * url.length;

	function drop(url: string): void {
		const old = kept.get(url);
		if (!old) return;
		size -= cost(url, old.bytes);
		kept.delete(url);
	}

	function keep(url: string, bytes: ArrayBuffer): void {
		drop(url);
		kept.set(url, { bytes, until: Date.now() + KEPT_MS });
		size += cost(url, bytes);
		for (const oldest of kept.keys()) {
			if (size <= keptBytes) break;
			drop(oldest);
		}
	}

	async function ask(url: string, signal: AbortSignal, priority?: 'low'): Promise<ArrayBuffer> {
		const r = await fetch(url, { signal, priority } as RequestInit);
		if (!r.ok)
			throw Object.assign(new Error(`${r.status} ${r.statusText}: ${url}`), { status: r.status });
		const bytes = await r.arrayBuffer();
		if (!r.headers?.get('Cache-Control')?.includes('no-store')) keep(url, bytes);
		return bytes;
	}

	function request(url: string, priority?: 'low'): Request {
		let req = running.get(url);
		if (req) return req;
		const stop = new AbortController();
		req = { stop, wanting: 0, answer: ask(url, stop.signal, priority) };
		running.set(url, req);
		const done = () => {
			if (running.get(url) === req) running.delete(url);
		};
		req.answer.then(done, done);
		return req;
	}

	return (url, signal, priority) => {
		if (signal?.aborted) return Promise.reject(signal.reason);
		const hit = kept.get(url);
		if (hit && hit.until > Date.now()) {
			kept.delete(url);
			kept.set(url, hit);
			return Promise.resolve(hit.bytes.slice(0));
		}
		const req = request(url, priority);
		req.wanting++;
		return new Promise((resolve, reject) => {
			const leave = () => {
				reject(signal!.reason);
				if (--req.wanting > 0) return;
				if (running.get(url) === req) running.delete(url);
				req.stop.abort();
			};
			signal?.addEventListener('abort', leave, { once: true });
			const settled = () => signal?.removeEventListener('abort', leave);
			req.answer.then(
				(bytes) => {
					settled();
					if (!signal?.aborted) resolve(bytes.slice(0));
				},
				(e) => {
					settled();
					reject(e);
				}
			);
		});
	};
}

export const trackTile = createTrackTiles();

/** The longest the fog waits for the points to unpack a tile. */
const UNPACK_CAP_MS = 2000;
/** The tiles the track points are unpacking. */
const unpacking = new Map<string, Promise<void>>();

/**
 * The points say what they are unpacking, which takes them longer than the fog's own reading: with
 * both layers on, the fog takes the tile after them, so that neither shows first.
 */
export function unpackingTile<T>(url: string, tile: Promise<T>): Promise<T> {
	const done: Promise<void> = tile.then(
		() => {},
		// A tile the points fail on is the fog's all the same.
		() => {}
	);
	unpacking.set(url, done);
	void done.then(() => {
		if (unpacking.get(url) === done) unpacking.delete(url);
	});
	return tile;
}

/** Settles once the points are through with a tile; at once when they do not have it. */
export function tileUnpacked(url: string): Promise<void> {
	const done = unpacking.get(url);
	if (!done) return Promise.resolve();
	return new Promise((resolve) => {
		const cap = setTimeout(resolve, UNPACK_CAP_MS);
		void done.then(() => {
			clearTimeout(cap);
			resolve();
		});
	});
}

/** The tile URL templates the fog has taken on and does not show yet. */
const coming = new Map<string, Promise<void>>();

/** The fog says which tiles it is about to show; it calls the answer once it does, or no longer will. */
export function fogComing(url: string): () => void {
	let shown!: () => void;
	const done = new Promise<void>((resolve) => (shown = resolve));
	coming.set(url, done);
	return () => {
		if (coming.get(url) === done) coming.delete(url);
		shown();
	};
}

/** For the points, whose view opens with the fog's; undefined: the fog has nothing to show first. */
export const fogToShow = (url: string): Promise<void> | undefined => coming.get(url);

/** The tile of a URL template, as deck.gl and MapLibre fill it in. */
export const tileUrl = (template: string, z: number, x: number, y: number): string =>
	template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

interface Drawn {
	done: Promise<void>;
	draw: () => void;
	drawn: boolean;
}
/** The templates the fog is filling tile by tile, and their tiles. */
const filling = new Map<string, Map<string, Drawn>>();

function drawnTile(tiles: Map<string, Drawn>, url: string): Drawn {
	const known = tiles.get(url);
	if (known) return known;
	let resolve!: () => void;
	const done = new Promise<void>((r) => (resolve = r));
	const made: Drawn = {
		done,
		drawn: false,
		draw: () => {
			made.drawn = true;
			resolve();
		}
	};
	tiles.set(url, made);
	return made;
}

/**
 * The fog says it shows a first view, which fills tile by tile: `drew` for each tile its picture has,
 * `end` once it has all of them or no longer will.
 */
export function fogFills(template: string): { drew(url: string): void; end(): void } {
	const tiles = new Map<string, Drawn>();
	filling.set(template, tiles);
	return {
		drew: (url) => drawnTile(tiles, url).draw(),
		end() {
			if (filling.get(template) === tiles) filling.delete(template);
			for (const t of tiles.values()) t.draw();
		}
	};
}

/** For the points, whose tile shows with the fog's; undefined: nothing to wait for. */
export function fogDraws(template: string, url: string): Promise<void> | undefined {
	const tiles = filling.get(template);
	if (!tiles) return undefined;
	const tile = drawnTile(tiles, url);
	return tile.drawn ? undefined : tile.done;
}
