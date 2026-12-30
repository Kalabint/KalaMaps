/**
 * Parsed-tile LRU cache + the deck-requested tile registry.
 *
 * The cache stores decoded JSON arrays keyed by the tile URL. loadTile is its
 * only reader and writer: DeckGL's getTileData and the prefetch warm loops both
 * go through it. getTileData records every tile index it asks for; the warm
 * loops build their URLs from exactly those indices. Deck is the source of truth for z/x/y —
 * computing tiles independently (own zoom rounding + snap tables) is how the
 * warm and foreground URLs drifted apart and the cache served nothing.
 */

export interface TileIndex {
	z: number;
	x: number;
	y: number;
}

/** Most tile indices kept: a view's worth, with room for the ring deck loads around it. */
const MAX_DECK_TILES = 33;
const deckTiles = new Map<string, TileIndex>();

export function recordDeckTile(z: number, x: number, y: number): void {
	if (deckTiles.size >= MAX_DECK_TILES) deckTiles.clear(); // viewport moved on; drop stale
	deckTiles.set(`${z}/${x}/${y}`, { z, x, y });
}

/** Snapshot of the tile indices deck currently cares about. */
export function currentDeckTiles(): TileIndex[] {
	return [...deckTiles.values()];
}

// ---------------------------------------------------------------------------
// LRU cache
// ---------------------------------------------------------------------------

class LRUCache<K, V> {
	private readonly cache = new Map<K, V>();
	constructor(private readonly maxSize: number) {}

	has(key: K): boolean {
		return this.cache.has(key);
	}

	get(key: K): V | undefined {
		if (!this.cache.has(key)) return undefined;
		// Move to tail (most-recently-used position).
		const val = this.cache.get(key)!;
		this.cache.delete(key);
		this.cache.set(key, val);
		return val;
	}

	set(key: K, val: V): void {
		if (this.cache.has(key)) this.cache.delete(key);
		else if (this.cache.size >= this.maxSize) {
			// Evict LRU entry (Map iterates in insertion order).
			this.cache.delete(this.cache.keys().next().value as K);
		}
		this.cache.set(key, val);
	}
}

/**
 * Room for every hour of the day plus the all-hours tile of each tile deck keeps
 * in view: the hour player cycles that whole set, and an LRU smaller than one
 * cycle evicts each tile before the player comes back to it.
 */
const tileParseCache = new LRUCache<string, unknown[]>(25 * MAX_DECK_TILES);

// ---------------------------------------------------------------------------
// Tile loader: cache first, one request per URL, a bounded number in flight
// ---------------------------------------------------------------------------

/** Requests on the wire at once. A view change asks for hundreds of tiles; sent
 * together they stall the main thread and queue behind the server's pool. */
const MAX_IN_FLIGHT = 8;

interface Job {
	url: string;
	/** One per caller; undefined = a caller that never gives up. */
	signals: (AbortSignal | undefined)[];
	/** Every caller so far only wants it in stock: sent when nothing else is, and cut off with them. */
	spare: boolean;
	cut: AbortController;
	promise: Promise<unknown[] | null>;
	settle: (data: unknown[] | null) => void;
}

/** Spare requests at once: tiles that nothing shows yet. */
const MAX_SPARE = 2;

/** Queued or running, by URL: a second caller joins the first one's request. */
const jobs = new Map<string, Job>();
const queue: Job[] = [];
const spares: Job[] = [];
const sent = new Set<Job>();

const given = (job: Job) => job.signals.every((s) => s?.aborted);

function forget(job: Job): void {
	if (jobs.get(job.url) === job) jobs.delete(job.url);
}

function send(job: Job): void {
	// Every caller has moved on (view or mode changed): never sent.
	if (given(job)) {
		forget(job);
		job.settle(null);
		return;
	}
	sent.add(job);
	globalThis
		.fetch(job.url, { method: 'GET', credentials: 'include', signal: job.cut.signal })
		.then(async (resp) => {
			if (!resp.ok) return null;
			const data = (await resp.json()) as unknown[];
			tileParseCache.set(job.url, data);
			return data;
		})
		.catch(() => null)
		.then((data) => {
			sent.delete(job);
			forget(job);
			job.settle(data);
			pump();
		});
}

function pump(): void {
	while (sent.size < MAX_IN_FLIGHT && queue.length > 0) send(queue.shift()!);
	// Spare ones only while nothing else waits or is on the wire.
	while (
		queue.length === 0 &&
		spares.length > 0 &&
		sent.size < MAX_SPARE &&
		[...sent].every((j) => j.spare)
	)
		send(spares.shift()!);
}

/** A spare request that all its callers have given up: out of the queue, or off the wire. */
function cutOff(job: Job): void {
	if (!job.spare || !given(job)) return;
	const at = spares.indexOf(job);
	forget(job);
	if (at < 0) return job.cut.abort();
	spares.splice(at, 1);
	job.settle(null);
}

/** Whether loadTile would answer this URL from memory. */
export function inMemory(url: string): boolean {
	return tileParseCache.has(url);
}

/**
 * A tile's parsed JSON, null when it could not be had: [] is a tile with nothing in it, and deck
 * keeps what it is given. `signal` withdraws this
 * caller while the request still waits; one already sent runs to its end and
 * warms the cache. `first` puts it ahead of the waiting ones: the tiles on
 * screen go before the hours being warmed. `spare` puts it behind all of them, and takes it off
 * the wire too once `signal` aborts, unless another caller has come to want it.
 */
export function loadTile(
	url: string,
	signal?: AbortSignal,
	first = false,
	spare = false
): Promise<unknown[] | null> {
	const cached = tileParseCache.get(url);
	if (cached) return Promise.resolve(cached);
	let job = jobs.get(url);
	if (job) {
		job.signals.push(signal);
		if (!spare && job.spare) {
			job.spare = false;
			const at = spares.indexOf(job);
			if (at >= 0) spares.splice(at, 1);
			if (at >= 0) queue.push(job);
		}
		const at = first ? queue.indexOf(job) : -1;
		if (at > 0) queue.unshift(...queue.splice(at, 1));
	} else {
		let settle!: (data: unknown[] | null) => void;
		const promise = new Promise<unknown[] | null>((resolve) => (settle = resolve));
		job = { url, signals: [signal], spare, cut: new AbortController(), promise, settle };
		jobs.set(url, job);
		if (spare) spares.push(job);
		else if (first) queue.unshift(job);
		else queue.push(job);
	}
	if (spare) {
		const own = job;
		signal?.addEventListener('abort', () => cutOff(own), { once: true });
	}
	pump();
	return job.promise;
}
