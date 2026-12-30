/**
 * Passes: click a spot, list every drive that passed there in a time range.
 *
 * Hosted by the /map `passes` tool. The query is /api/passes (segment match on
 * km_pruned, see storage/passes.ts); each pass comes with the whole drive it
 * belongs to, and the list is trip-replay's drive list (DriveRows, one row per
 * drive, passes of one run merged; a pass with no resolvable drive is left out
 * and counted).
 * Marks work as in trip-replay (driveMarks): a plain tap opens one drive
 * through the point-route path (extent endpoint, then the track) and its
 * TripLinks; a ctrl/cmd/shift tap, any tap while several are marked, or a slide
 * over rows marks drives, and all marked drives are drawn and framed together.
 *
 * The host owns what the query is scoped to: the time range (setRange) and,
 * through the `selectedDevices` store (the shared DevicePanel selection), the
 * devices; a burst of selection changes commits once (passesScope). With no
 * device selected there is no scope and nothing is queried. attach() binds a
 * map: the click that sets the spot or picks a drawn drive, and the moveend
 * refinement of the loaders. Nothing is queried or loaded while no map is
 * attached.
 */
import { tick, untrack } from 'svelte';
import { fromStore, get } from 'svelte/store';
import { browser } from '$app/environment';
import type * as maplibregl from 'maplibre-gl';
import type { Drive } from '$lib/components/insights/DriveList.svelte';
import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
import { selectedDevices } from '$lib/stores/devices';
import { editingEndpoint, passesMode, setMapMode } from '$lib/stores/ui';
import {
	clearPointRoute,
	frameTracks,
	pointRouteLoading,
	pointRoutePath,
	pointRouteStats,
	selectPointRoute
} from '$lib/stores/pointRoute';
import {
	buildTrackSegments,
	nearestSegmentPx,
	type TrackSegment
} from '$lib/utils/follow/pathClick';
import { casingLayer, coreLayer } from '$lib/utils/trackLine';
import { chevronConfig } from '$lib/utils/chevronLayer';
import { markerLayer } from '$lib/utils/mapMarker';
import { deviceCss } from '$lib/utils/deviceColor';
import { deviceRefKey, encodeDeviceRefs } from '$lib/deviceRef';
import { createScopeDebouncer } from '$lib/components/passes/passesScope';
import { applySweep, type DriveMarks } from '$lib/utils/driveMarks';
import { FIT_ZOOM, fetchTrackWindow } from '$lib/utils/tripReplayApi';
import { LodTrackLoader } from '$lib/utils/follow/trackLod';
import type { TrackPoint, ZoomBracketRange } from '$lib/utils/follow/trackLod';
import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';

export interface Pass {
	serverId: string;
	deviceId: number;
	first: string;
	last: string;
	kmh: number | null;
	/** The whole drive this pass belongs to; null when none could be resolved. */
	drive: Drive | null;
}
/** One list row: a drive, whichever passes of it were found. */
export interface Row extends Drive {
	/** deviceRefKey, as DriveRows' tag and keys read it. */
	device: string;
	key: string;
	serverId: string;
	deviceId: number;
	/** A time (epoch s) inside the pass: what opening the drive resolves it from. */
	at: number;
}

const PAGE = 50;
/** The server caps the radius at 100 m (storage/passes.ts MAX_RADIUS_M); the input just mirrors it. */
export const RADIUS_MAX_M = 100;
/** How near a click must be to a drawn line to pick its drive, px. */
const PICK_PX = 8;
const BUCKETS = 12;
const bucketOf = (key: string) =>
	[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % BUCKETS;

type Track = {
	base: TrackPoint[];
	/** What the segments were built from: the base and the refined patches. */
	pos: TrackPoint[];
	casing: number[][];
	segments: TrackSegment[];
};
type Bucket = { casing: { path: number[][] }[]; core: TrackSegment[] };
const emptyBuckets = (): Bucket[] =>
	Array.from({ length: BUCKETS }, () => ({ casing: [], core: [] }));

export interface PassesOptions {
	/** Zoom->detail ranges of the LOD pyramid, as trip-replay's loader needs them. */
	layerConfig: ZoomBracketRange[];
	devices: { serverId: string; id: number; name: string }[];
	/** The host's camera authority, for framing the opened and the marked drives. */
	viewport: () => ViewportManager | null;
	/** Whether to draw the open drive's own pair; false for a host that already draws the point-route line. Default true. */
	drawSelected?: boolean;
	/** Called with the deck layer configs whenever they change (for a host that cannot read `layers`). */
	onlayers?: (configs: unknown[]) => void;
	/** Called whenever the search's loading state changes (for a host that shows it somewhere else). */
	onloading?: (on: boolean) => void;
	/** Called once for each map click that sets the spot (not for a picked drive or a re-search). */
	onspot?: () => void;
}

export class PassesController {
	// ── Query inputs ──────────────────────────────────────────────────────────
	radius = $state(15);
	spot = $state<{ lng: number; lat: number } | null>(null);
	range = $state({ from: new Date(), to: new Date() });

	// ── Result ────────────────────────────────────────────────────────────────
	passes = $state<Pass[]>([]);
	total = $state(0);
	loading = $state(false);
	error = $state<string | null>(null);
	/** Key of the drive open in the point-route panel. */
	chosen = $state<string | null>(null);
	/** The marked drives, in the order marked. */
	marks = $state<Row[]>([]);
	/** The marks as a slide in progress would leave them; null: no slide. */
	preview = $state<Row[] | null>(null);
	/** A map is attached: only then is anything queried, loaded or drawn. */
	active = $state(false);

	readonly tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

	#opts: PassesOptions;
	#devices = fromStore(selectedDevices);
	// The query's device scope: the shared selection as a `device_ids` CSV,
	// committed after a burst of selection changes quiets (see passesScope).
	#scope = $state(encodeDeviceRefs(this.#devices.current));
	#scopePush = createScopeDebouncer((ids) => (this.#scope = ids));
	#path = fromStore(pointRoutePath);
	#stats = fromStore(pointRouteStats);
	#loadingRoute = fromStore(pointRouteLoading);
	#map: maplibregl.Map | null = null;
	#more: AbortController | null = null;
	#stop: () => void;

	constructor(opts: PassesOptions) {
		this.#opts = opts;
		this.#stop = $effect.root(() => {
			$effect(() => this.#scopePush.push(this.#devices.current));
			$effect(() => this.#requery());
			$effect(() => this.#syncLoaders());
			$effect(() => this.#frameMarks());
			$effect(() => this.#frameOpened());
			$effect(() => {
				const l = this.layers;
				untrack(() => this.#opts.onlayers?.(l));
			});
			$effect(() => {
				const on = this.loading;
				untrack(() => this.#opts.onloading?.(on));
			});
		});
	}

	setRange(from: Date, to: Date): void {
		if (from.getTime() !== this.range.from.getTime() || to.getTime() !== this.range.to.getTime())
			this.range = { from, to };
	}

	nameOf = (r: Row) =>
		this.#opts.devices.find((d) => d.serverId === r.serverId && d.id === r.deviceId)?.name ??
		`Device ${r.deviceId}`;
	colorOf = (r: Row) => deviceCss(r);

	/** No scope to search in: the shared selection is empty. */
	get noScope(): boolean {
		return this.#scope === '';
	}

	// One row per drive: passes of the same run resolve to the same one.
	rows = $derived.by(() => {
		const seen = new Set<string>();
		const out: Row[] = [];
		for (const p of this.passes) {
			if (!p.drive) continue;
			const device = deviceRefKey(p);
			const key = `${device}:${p.drive.startedAt}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				...p.drive,
				device,
				key,
				serverId: p.serverId,
				deviceId: p.deviceId,
				at: (Date.parse(p.first) + Date.parse(p.last)) / 2000
			});
		}
		return out.sort((a, b) => b.startedAt - a.startedAt);
	});
	unresolved = $derived(this.passes.filter((p) => !p.drive).length);

	#query(offset: number, signal: AbortSignal): Promise<Response> {
		const spot = this.spot!;
		const q = new URLSearchParams({
			lng: String(spot.lng),
			lat: String(spot.lat),
			from: this.range.from.toISOString(),
			to: this.range.to.toISOString(),
			radius_m: String(this.radius),
			tz: this.tz,
			limit: String(PAGE),
			offset: String(offset)
		});
		// Always scoped to the shared selection; an empty selection is noScope, and
		// the query does not run.
		q.set('device_ids', this.#scope);
		return fetch(`/api/passes?${q}`, { cache: 'no-store', signal });
	}

	// New spot, range, scope or radius (all read synchronously by #query): a fresh
	// first page. A superseded request is aborted; so is one still out when the
	// map goes.
	#requery(): (() => void) | void {
		const spot = this.spot;
		const noScope = this.noScope;
		void this.range;
		void this.radius;
		const active = this.active;
		return untrack(() => {
			this.#more?.abort();
			this.error = null;
			this.chosen = null;
			this.marks = [];
			this.preview = null;
			if (!active || !spot) {
				this.passes = [];
				this.total = 0;
				this.loading = false;
				return;
			}
			if (noScope) {
				this.passes = [];
				this.total = 0;
				this.loading = false;
				return;
			}
			const ctl = new AbortController();
			this.#more = ctl;
			this.loading = true;
			(async () => {
				try {
					const res = await this.#query(0, ctl.signal);
					if (!res.ok) throw new Error(`passes ${res.status}`);
					const body: { total: number; passes: Pass[] } = await res.json();
					this.passes = body.passes;
					this.total = body.total;
				} catch (e) {
					if (e instanceof Error && e.name === 'AbortError') return;
					this.passes = [];
					this.total = 0;
					this.error = e instanceof Error ? e.message : 'Lookup failed';
				} finally {
					if (this.#more === ctl) this.loading = false;
				}
			})();
			return () => ctl.abort();
		});
	}

	loadMore = async (): Promise<void> => {
		const ctl = new AbortController();
		this.#more = ctl;
		this.loading = true;
		try {
			const res = await this.#query(this.passes.length, ctl.signal);
			if (!res.ok) throw new Error(`passes ${res.status}`);
			const body: { passes: Pass[] } = await res.json();
			this.passes = [...this.passes, ...body.passes];
		} catch (e) {
			if (!(e instanceof Error && e.name === 'AbortError'))
				this.error = e instanceof Error ? e.message : 'Lookup failed';
		} finally {
			if (this.#more === ctl) this.loading = false;
		}
	};

	/** Opens the drive in the point-route panel: the extent endpoint resolves it from a time inside the pass. */
	open = (r: Row): void => {
		this.chosen = r.key;
		// The track loaded now is not the one being asked for: a new load brings a new array.
		this.#framed = this.#path.current;
		void selectPointRoute(r.deviceId, r.serverId, r.at);
	};

	/** Takes `next` as the marks; the last one is the drive the panel shows. */
	#commitMarks(next: Row[]): void {
		this.marks = next;
		const last = next[next.length - 1];
		if (last && last.key !== this.chosen) this.open(last);
	}

	/** A tap: a modifier key or several marks toggle the row; otherwise it is the plain pick of one drive. */
	#tap = (r: Row, e: MouseEvent): void => {
		if (!(e.ctrlKey || e.metaKey || e.shiftKey || this.marks.length > 1)) {
			this.marks = [r];
			this.open(r);
			return;
		}
		this.#commitMarks(applySweep(this.marks, [r], !this.marks.some((m) => m.key === r.key)));
	};

	#slideBase: Row[] | null = null;
	#slide = (swept: Row[], on: boolean, end: boolean): void => {
		this.#slideBase ??= this.marks;
		const next = applySweep(this.#slideBase, swept, on);
		if (!end) {
			this.preview = next;
			return;
		}
		this.#slideBase = null;
		this.preview = null;
		this.#commitMarks(next);
	};

	/** Marked rows show only with several (a single mark is the open row), or while sliding. */
	driveMarks: DriveMarks<Row> = {
		on: (r) => {
			const shown = this.preview ?? (this.marks.length > 1 ? this.marks : []);
			return shown.some((m) => m.key === r.key);
		},
		tap: this.#tap,
		slide: this.#slide
	};

	clearSpot = (): void => {
		this.spot = null;
		this.chosen = null;
		clearPointRoute();
	};

	// ── Map ───────────────────────────────────────────────────────────────────
	/**
	 * Binds a map: its click sets the spot (or picks a drawn drive) and its
	 * moveend refines the loaders. With `mode`, the click is the empty-map click of
	 * the `passes` mode, which this takes (the other modes go off) and releases on
	 * detach. Returns the detach: unbinds, aborts the query and the loaders and
	 * empties the result.
	 */
	attach(m: maplibregl.Map, mode = false): () => void {
		this.#map = m;
		this.active = true;
		if (mode) setMapMode('passes');
		const onClick = (e: maplibregl.MapMouseEvent) => {
			// Re-picking a route endpoint takes the click first (handleMapClick).
			if (mode && (!get(passesMode) || get(editingEndpoint) !== null)) return;
			const hit = this.#driveAt(e);
			if (hit) void this.#selectDrive(hit);
			else {
				this.spot = { lng: e.lngLat.lng, lat: e.lngLat.lat };
				this.#opts.onspot?.();
			}
		};
		m.on('click', onClick);
		// Camera settled: refine the marked drives to what the map shows (as trip-replay does).
		const onMoveEnd = () => this.#refineScheduler.schedule();
		m.on('moveend', onMoveEnd);
		return () => {
			m.off('click', onClick);
			m.off('moveend', onMoveEnd);
			this.#refineScheduler.cancel();
			this.#map = null;
			this.active = false;
			this.#more?.abort();
			this.#dropLoaders();
			if (mode && get(passesMode)) setMapMode(null);
		};
	}

	/**
	 * The drive whose drawn line is nearest a click, if within PICK_PX: a CPU test
	 * over the segments already held per drive, so the lines stay unpickable and the
	 * map pays no picking while it moves. Several marks: the marked drives; else the
	 * open one.
	 */
	#driveAt(e: maplibregl.MapMouseEvent): string | null {
		const { x, y } = e.point;
		const at = e.lngLat;
		const m = e.target;
		const px = {
			lng: Math.abs(m.unproject([x + 1, y]).lng - at.lng),
			lat: Math.abs(m.unproject([x, y + 1]).lat - at.lat)
		};
		const path = this.#path.current;
		const cands: [string, TrackSegment[]][] =
			this.marks.length > 1
				? this.#byBucket.flatMap((b) =>
						[...b].map(([k, t]): [string, TrackSegment[]] => [k, t.segments])
					)
				: this.chosen && path.length > 1
					? [[this.chosen, buildTrackSegments(path)]]
					: [];
		let best: string | null = null;
		let bestPx = PICK_PX;
		for (const [key, segs] of cands) {
			const d = nearestSegmentPx(segs, at, px);
			if (d <= bestPx) [best, bestPx] = [key, d];
		}
		return best;
	}

	/** A clicked line selects its drive: as opening its row (the marks stay), and the row scrolled into view. */
	async #selectDrive(key: string): Promise<void> {
		const r = this.rows.find((x) => x.key === key);
		if (!r) return;
		if (this.chosen !== key) this.open(r);
		await tick();
		document
			.querySelector(`button.row[data-key="${CSS.escape(key)}"]`)
			?.scrollIntoView({ block: 'nearest' });
	}

	// ── Loaders ───────────────────────────────────────────────────────────────
	// The marked drives, each through trip-replay's LOD loader: its whole window at
	// FIT_ZOOM is the skeleton, viewport patches refine what the map shows. A drive
	// stays loaded while it stays marked; unmarking aborts and drops it. Raw state:
	// a deep $state would proxy every point array, and each read would go through
	// the proxy. A drive's casing path and segments are built once, when its loader
	// emits. The drives are drawn in BUCKETS fixed bucket pairs of layers, not a
	// pair each (hundreds of marked drives made hundreds of layers, each costing
	// GL state work on every frame): a drive keeps its bucket by a hash of its key,
	// and an emit rebuilds only its bucket's data, so deck re-tessellates only that.
	/** Each bucket's drives by key: an emit touches only its own bucket's map. */
	#byBucket = Array.from({ length: BUCKETS }, () => new Map<string, Track>());
	#trackOf = (key: string) => this.#byBucket[bucketOf(key)].get(key);
	/** Bumped when a drive's first track lands or a drive is dropped: what the framing waits on. */
	#trackVersion = $state(0);
	#buckets = $state.raw<Bucket[]>(emptyBuckets());
	// An emit marks its bucket dirty; the flush rebuilds the dirty buckets' layer data
	// once. A wave of responses (one patch per marked drive on each camera move)
	// lands ~18 emits a frame, and rebuilding per emit re-tessellated most buckets on
	// every frame of it. The flush runs after 200 ms without an emit, or at the latest
	// 1 s after the last one (createBurstDebounce): a wave of ~1.5 s costs a few
	// rebuilds per bucket, and the drives still fill in while it runs.
	#dirty = new Set<number>();
	#flusher = createBurstDebounce(() => this.#flush(), 200, 1000);
	#loaders = new Map<string, { loader: LodTrackLoader; ctl: AbortController }>();

	#flush(): void {
		if (!this.#dirty.size) return;
		this.#buckets = this.#buckets.map((x, i) => {
			if (!this.#dirty.has(i)) return x;
			const mine = [...this.#byBucket[i].values()];
			return {
				casing: mine.filter((t) => t.casing.length > 1).map((t) => ({ path: t.casing })),
				core: mine.flatMap((t) => t.segments)
			};
		});
		this.#dirty.clear();
	}

	#setTrack(key: string, track: Track): void {
		const b = bucketOf(key);
		if (!this.#byBucket[b].has(key)) this.#trackVersion++;
		this.#byBucket[b].set(key, track);
		this.#dirty.add(b);
		this.#flusher.schedule();
	}
	#dropTrack(key: string): void {
		const b = bucketOf(key);
		if (!this.#byBucket[b].delete(key)) return;
		this.#dirty.add(b);
		this.#trackVersion++;
	}

	#refine(only?: LodTrackLoader): void {
		const map = this.#map;
		if (!map) return;
		const b = map.getBounds();
		const rect = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
		for (const { loader } of only ? [{ loader: only }] : this.#loaders.values())
			loader.requestVisible(rect, map.getZoom());
	}
	#refineScheduler = createBurstDebounce(() => this.#refine());

	#loadMarked(m: Row): void {
		const ctl = new AbortController();
		const from = new Date(m.startedAt);
		const to = new Date(m.endedAt);
		const loader = new LodTrackLoader({
			layerConfig: this.#opts.layerConfig,
			fetchWindow: (f, t, zoom, signal, bbox) =>
				fetchTrackWindow(m.deviceId, m.serverId, f, t, zoom, { signal, bbox }),
			onData: (pos, _detail, base) =>
				this.#setTrack(m.key, {
					base,
					pos,
					casing: pos.map((pt) => [pt.lng, pt.lat]),
					segments: buildTrackSegments(pos)
				})
		});
		this.#loaders.set(m.key, { loader, ctl });
		fetchTrackWindow(m.deviceId, m.serverId, from, to, FIT_ZOOM, { signal: ctl.signal })
			.then((r) => {
				loader.seedOverview(r.positions, r.detail, from, to);
				this.#refine(loader);
			})
			.catch((e) => {
				if (!(e instanceof Error && e.name === 'AbortError'))
					this.error = e instanceof Error ? e.message : 'Track failed';
			});
	}

	/** Aborts every loader and drops every track. */
	#dropLoaders(): void {
		for (const { loader, ctl } of this.#loaders.values()) {
			ctl.abort();
			loader.destroy();
		}
		this.#loaders.clear();
		for (const m of this.#byBucket) for (const k of [...m.keys()]) this.#dropTrack(k);
		this.#flusher.cancel();
		this.#flush();
	}

	#syncLoaders(): void {
		const want = this.active && this.marks.length > 1 ? this.marks : [];
		untrack(() => {
			const keys = new Set(want.map((m) => m.key));
			for (const [k, { loader, ctl }] of this.#loaders)
				if (!keys.has(k)) {
					ctl.abort();
					loader.destroy();
					this.#loaders.delete(k);
				}
			// A drive leaves the map at once, not on the flush's schedule.
			for (const m of this.#byBucket)
				for (const k of m.keys()) if (!keys.has(k)) this.#dropTrack(k);
			this.#flusher.cancel();
			this.#flush();
			for (const m of want) if (!this.#loaders.has(m.key)) this.#loadMarked(m);
		});
	}

	// The marked drives, framed together once they are all in.
	#framedMarks = '';
	#frameMarks(): void {
		const want = this.active && this.marks.length > 1 ? this.marks : [];
		void this.#trackVersion;
		const paths = want.map((m) => this.#trackOf(m.key)?.base ?? []);
		const sig = want.map((m) => m.key).join();
		const vm = this.#opts.viewport();
		if (vm && want.length && paths.every((p) => p.length > 1) && this.#framedMarks !== sig) {
			this.#framedMarks = sig;
			frameTracks(vm, paths, 0.1);
		}
		if (!want.length) this.#framedMarks = '';
	}

	// A chosen pass was asked for: frame its drive once it has loaded (several marks: the marks framing above).
	#framed: unknown = null;
	#frameOpened(): void {
		const path = this.#path.current;
		const vm = this.#opts.viewport();
		// No drive chosen (a new search): the loaded track is left from an earlier pick, never to be framed.
		if (this.chosen === null) this.#framed = path;
		else if (
			this.active &&
			vm &&
			this.marks.length < 2 &&
			this.#stats.current &&
			path.length > 1 &&
			this.#framed !== path
		) {
			this.#framed = path;
			frameTracks(vm, [path], 0.1);
		}
	}

	// ── Drawing ───────────────────────────────────────────────────────────────
	/**
	 * The open drive's casing and segments, which the highlight pair draws: with
	 * several marks the cached track of `chosen`, else the single open drive's
	 * path. Held by identity, so a layers rebuild does not re-tessellate it, and
	 * apart from the buckets, so selecting never touches their data.
	 */
	#selected = $derived.by(() => {
		let track: Track | null;
		if (this.marks.length > 1) {
			void this.#buckets; // a flush may have replaced the track
			void this.#trackVersion;
			// The card's clear leaves `chosen` set, but ends the highlight.
			const t =
				this.chosen && (this.#stats.current || this.#loadingRoute.current)
					? this.#trackOf(this.chosen)
					: undefined;
			track = t && t.casing.length > 1 ? t : null;
		} else {
			const path = this.#path.current;
			track =
				path.length > 1
					? {
							base: path,
							pos: path,
							casing: path.map((pt) => [pt.lng, pt.lat]),
							segments: buildTrackSegments(path)
						}
					: null;
		}
		return track && { ...track, casing: [{ path: track.casing }] };
	});

	/** The deck layer configs: the spot, the marked drives (casings under cores), the open drive on top. */
	layers = $derived.by((): unknown[] => {
		if (!this.active) return [];
		const spot = this.spot;
		const sel = this.#opts.drawSelected === false ? null : this.#selected;
		return [
			// Several marks: every casing under every core, the open drive's pair over them all.
			...(this.marks.length > 1
				? [
						...this.#buckets.flatMap((b, i) =>
							b.casing.length ? [casingLayer(`passes-b${i}-casing`, b.casing)] : []
						),
						...this.#buckets.flatMap((b, i) =>
							b.core.length ? [coreLayer(`passes-b${i}-core`, b.core)] : []
						)
					]
				: []),
			...(sel
				? [
						casingLayer('passes-selected-casing', sel.casing),
						coreLayer('passes-selected-core', sel.segments),
						chevronConfig('passes-selected-chevrons', {
							data: sel.segments,
							positions: sel.pos,
							base: sel.base
						})
					]
				: []),
			...(spot
				? [
						{
							id: 'passes-radius',
							type: 'ScatterplotLayer',
							data: [{ position: [spot.lng, spot.lat] }],
							getPosition: (d: { position: [number, number] }) => d.position,
							radiusUnits: 'meters',
							getRadius: this.radius,
							filled: false,
							stroked: true,
							getLineColor: [255, 255, 255, 230],
							lineWidthMinPixels: 2,
							radiusMinPixels: 4,
							radiusMaxPixels: 2000,
							pickable: false
						},
						markerLayer('passes-spot', [spot.lng, spot.lat], 'origin')
					]
				: [])
		];
	});

	/** Stops the effects and everything in flight (the host page going). */
	destroy(): void {
		this.#stop();
		this.#scopePush.cancel();
		this.#more?.abort();
		this.#refineScheduler.cancel();
		this.#dropLoaders();
		// The effects that would have said so are stopped, and a search left in
		// flight ends after them: nothing is loading any more.
		this.#opts.onloading?.(false);
	}
}
