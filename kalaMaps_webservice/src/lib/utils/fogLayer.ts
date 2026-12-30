/**
 * The fog of war: a MapLibre heatmap over the track tiles that only counts, and
 * the cover over the ground that its density opens (fogCover.ts).
 */
import maplibregl from 'maplibre-gl';
import { createSourceSwap } from '$lib/utils/sourceSwap';
import { fogComing, fogFills, tileUnpacked, tileUrl, trackTile } from '$lib/utils/trackTiles';
import { mountCover, type Cover, type CoverLook, type Ground } from '$lib/utils/fogCover';

export interface FogSettings extends CoverLook {
	intensity: number;
}

/** The brush and the look, the one place to change them. */
export const FOG_DEFAULTS: FogSettings = {
	// Small, so that one fix opens its road and not the quarter. From zoom 17 on the points lie some
	// 80 px apart and the brush has to span that. The stops at 6 and 16 are against beads.
	radius: [
		[4, 8],
		[6, 9],
		[8, 10],
		[12, 17],
		[14, 32],
		[16, 95],
		[17, 131],
		[20, 320]
	],
	intensity: 2.4,
	thick: 0.95,
	clearAt: 0.9,
	swell: 260,
	edge: 34,
	lift: 0.9
};

/** Deepest tile level: MapLibre's own limit, as the track points have none. */
const MAX_LEVEL = 22;
/** Tiles fetched ahead at once, and the most for one view (a tilted one reaches far). */
const AHEAD_AT_ONCE = 2;
const AHEAD_MOST = 12;
/** A view that has stood this long is worth fetching ahead for. */
const REST_MS = 250;

/** The tile level of the fog and of the track points at a map zoom. */
const level = (zoom: number) => Math.min(MAX_LEVEL, Math.max(0, Math.round(zoom)));

/** A view's bounding box in world coordinates, 0..1 from the west and the north: x0, y0, x1, y1. */
export type Box = [number, number, number, number];

/** The tiles [z, x, y] a box touches, nearest to its middle first. */
function touched([x0, y0, x1, y1]: Box, z: number): [number, number, number][] {
	const n = 2 ** z;
	const [mx, my] = [((x0 + x1) / 2) * n, ((y0 + y1) / 2) * n];
	const out = new Map<string, { at: [number, number, number]; far: number }>();
	const last = Math.min(Math.floor(x1 * n), Math.floor(x0 * n) + n - 1);
	for (let x = Math.floor(x0 * n); x <= last; x++)
		for (let y = Math.max(0, Math.floor(y0 * n)); y <= Math.min(n - 1, Math.floor(y1 * n)); y++) {
			const at: [number, number, number] = [z, ((x % n) + n) % n, y];
			out.set(at.join('/'), { at, far: Math.hypot(x + 0.5 - mx, y + 0.5 - my) });
		}
	return [...out.values()].sort((a, b) => a.far - b.far).map((t) => t.at);
}

const grown = ([x0, y0, x1, y1]: Box, k: number): Box => {
	const [dx, dy] = [((x1 - x0) * (k - 1)) / 2, ((y1 - y0) * (k - 1)) / 2];
	return [x0 - dx, y0 - dy, x1 + dx, y1 + dy];
};

/**
 * The tiles a view is likely to want next: those of one zoom level further out, then those of its own
 * level that a view grown by half touches.
 */
export function tilesAhead(zoom: number, box: Box): [number, number, number][] {
	const z = level(zoom);
	const out = level(zoom - 1) < z ? touched(grown(box, 2), level(zoom - 1)) : [];
	const have = new Set(touched(box, z).map(String));
	const around = touched(grown(box, 1.5), z).filter((t) => !have.has(String(t)));
	return [...out, ...around].slice(0, AHEAD_MOST);
}

const mercator = (lng: number, lat: number): [number, number] => [
	(lng + 180) / 360,
	0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)
];

/** The fog's MapLibre protocol: its tiles come from the store the track points share. */
const PROTOCOL = 'kmtrack';
/** Fogs on any map: the protocol is there while there is one. */
let fogs = 0;

export function loadFogTile(
	params: maplibregl.RequestParameters,
	callback: maplibregl.ResponseCallback<ArrayBuffer>
): maplibregl.Cancelable {
	const stop = new AbortController();
	const url = params.url.slice(`${PROTOCOL}://`.length);
	// A request MapLibre has cancelled gets no answer.
	trackTile(url, stop.signal).then(
		async (bytes) => {
			await tileUnpacked(url);
			if (!stop.signal.aborted) callback(null, bytes, null, null);
		},
		(e) => stop.signal.aborted || callback(e)
	);
	return { cancel: () => stop.abort() };
}

/**
 * Fetches the tiles ahead of a resting view into the track tiles' store, which answers the fog and
 * the points later. `source` names the fog's source while it has all its tiles.
 */
function mountAhead(m: maplibregl.Map, source: () => { id: string; url: string } | null) {
	/** Fetched or on the way. */
	const asked = new Set<string>();
	const running = new Map<string, AbortController>();
	let queue: string[] = [];
	let timer: ReturnType<typeof setTimeout> | null = null;

	function next(): void {
		while (running.size < AHEAD_AT_ONCE && queue.length) {
			const url = queue.shift()!;
			if (asked.has(url)) continue;
			const stop = new AbortController();
			asked.add(url);
			running.set(url, stop);
			trackTile(url, stop.signal, 'low')
				.catch(() => asked.delete(url))
				.finally(() => {
					if (running.get(url) !== stop) return;
					running.delete(url);
					next();
				});
		}
	}

	function run(): void {
		timer = null;
		const s = source();
		const saving = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
		if (!s || saving || m.isMoving() || !m.isSourceLoaded(s.id)) return;
		const b = m.getBounds();
		const [x0, y0] = mercator(b.getWest(), b.getNorth());
		const [x1, y1] = mercator(b.getEast(), b.getSouth());
		queue = tilesAhead(m.getZoom(), [x0, y0, x1, y1]).map((t) => tileUrl(s.url, ...t));
		next();
	}

	/** Not put off by further events: live data would put it off for good. */
	const soon = () => {
		timer ??= setTimeout(run, REST_MS);
	};
	const halt = () => {
		if (timer) clearTimeout(timer);
		timer = null;
		queue = [];
		for (const [url, stop] of running) {
			asked.delete(url);
			stop.abort();
		}
		running.clear();
	};
	m.on('movestart', halt);
	m.on('moveend', soon);
	m.on('sourcedata', soon);
	m.on('idle', soon);
	return {
		soon,
		halt,
		destroy() {
			halt();
			m.off('movestart', halt);
			m.off('moveend', soon);
			m.off('sourcedata', soon);
			m.off('idle', soon);
		}
	};
}

/** The density alone: the heatmap's own colours stay out of sight, fogCover.ts reads what it counted. */
export function fogPaint(s: FogSettings): Record<string, unknown> {
	return {
		'heatmap-weight': 1,
		'heatmap-intensity': s.intensity,
		'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], ...s.radius.flat()],
		'heatmap-color': [
			'interpolate',
			['linear'],
			['heatmap-density'],
			0,
			'rgba(0, 0, 0, 0)',
			1,
			'rgba(0, 0, 0, 0)'
		],
		'heatmap-opacity': 1
	};
}

/** The track tiles' MVT layer (queries/mvt.ts). */
const SOURCE_LAYER = 'base_features';
const COVER = 'fog-cover';

export interface Fog {
	/** The track tile URL that opens the fog; '' closes it. */
	set(url: string): void;
	paint(s: FogSettings): void;
	/** Takes the cover and the heatmap off at once. */
	destroy(): void;
}

/**
 * Puts the fog on a map. The layers go in as soon as the style takes them: at
 * once, else on style.load (before any basemap tile draws). getStyle is
 * undefined until then; isStyleLoaded is also false while any tile is arriving,
 * and `idle` then comes seconds late. `set` and `paint` before that are kept and
 * applied then. A map still loading has the fog from its first picture.
 */
export function mountFog(
	m: maplibregl.Map,
	initial: FogSettings,
	ground: Ground,
	/** Told when the fog starts and stops waiting for tiles of the view. */
	onloading?: (loading: boolean) => void
): Fog {
	let settings = initial;
	let url = '';
	let swap: ReturnType<typeof createSourceSwap> | null = null;
	let cover: Cover | null = null;
	let ahead: ReturnType<typeof mountAhead> | null = null;
	if (fogs++ === 0) maplibregl.addProtocol(PROTOCOL, loadFogTile);
	let gone = false;
	/** Tells the points that what they wait for is shown, or will not be. */
	let shows: (() => void) | null = null;
	const source = (u: string) => u && `${PROTOCOL}://${u}`;
	let busy = false;
	const say = (b: boolean) => {
		if (b !== busy) onloading?.((busy = b));
	};
	// Before the style is ready there is no source yet to ask.
	const tell = () => onloading && say(!!url && (swap?.loading ?? true));
	/** While the first view fills tile by tile: the points take each tile along. */
	let fill: ReturnType<typeof fogFills> | null = null;
	const fillEnd = () => {
		fill?.end();
		fill = null;
	};
	const filled = (e: {
		sourceId?: string;
		tile?: { state: string; tileID: { canonical: { z: number; x: number; y: number } } };
	}) => {
		if (!fill || !live || e.sourceId !== live.id) return;
		// The picture has it from the next frame, in which the points draw it too.
		if (e.tile?.state === 'loaded') {
			const { z, x, y } = e.tile.tileID.canonical;
			fill.drew(tileUrl(live.url, z, x, y));
		}
		// Asked before a tile has been, a source says that it is loaded.
		if (e.tile && m.isSourceLoaded(live.id)) fillEnd();
	};
	/** A failed tile brings no event of its own: at rest the picture has all it will. */
	const rested = () => {
		if (live) fillEnd();
	};
	const LOADING_EVENTS = ['sourcedataloading', 'sourcedata', 'idle'] as const;
	/** The source being shown and its URL. */
	let live: { id: string; url: string } | null = null;
	const ready = () => {
		if (swap || !m.getStyle()) return;
		m.off('style.load', ready);
		cover = mountCover(m, COVER, { look: settings, ground, atOnce: !m.areTilesLoaded() });
		swap = createSourceSwap(m, {
			id: 'fog',
			layer: { type: 'heatmap', 'source-layer': SOURCE_LAYER },
			paint: fogPaint(settings),
			opacity: 'heatmap-opacity',
			// The same tiles as the track points: asked of the server once, the points and the opening
			// come together.
			roundZoom: true,
			before: COVER,
			onshown: () => {
				const id = swap?.shown ?? null;
				live = id ? { id, url } : null;
				shows?.();
				cover?.open(id);
				ahead?.soon();
			}
		});
		// Nothing ahead while another range or device set is on its way.
		ahead = mountAhead(m, () => (live?.url === url ? live : null));
		// After the swap's own handlers, which show a layer that has loaded.
		if (onloading) for (const e of LOADING_EVENTS) m.on(e, tell);
		m.on('sourcedata', filled);
		m.on('idle', rested);
		swap.set(source(url));
		tell();
	};
	m.on('style.load', ready);
	ready();
	return {
		set(u) {
			if (u !== url) {
				ahead?.halt();
				shows?.();
				shows = u ? fogComing(u) : null;
				fillEnd();
				if (u && !live) fill = fogFills(u);
			}
			url = u;
			swap?.set(source(url));
			tell();
		},
		paint(s) {
			settings = s;
			swap?.paint(fogPaint(s));
			cover?.look(s);
		},
		destroy() {
			m.off('style.load', ready);
			shows?.();
			fillEnd();
			m.off('sourcedata', filled);
			m.off('idle', rested);
			if (onloading) for (const e of LOADING_EVENTS) m.off(e, tell);
			say(false);
			ahead?.destroy();
			ahead = null;
			swap?.destroy();
			swap = null;
			cover?.destroy();
			cover = null;
			// After the source, whose requests MapLibre cancels with it.
			if (!gone && --fogs === 0) maplibregl.removeProtocol(PROTOCOL);
			gone = true;
		}
	};
}
