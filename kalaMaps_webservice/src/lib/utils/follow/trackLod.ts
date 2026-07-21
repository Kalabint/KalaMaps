// LOD track loading: coarse overview + fine inner windows, extracted from
// /trip-replay so /tripshare shares the same scalable path (an arbitrary
// window — 2 years+ — loads as a bounded, progressively-refined track, never a
// flat dump). Server-side thinning does the real work (km_pruned LOD query);
// this module owns the client half: fetch orchestration, abort/debounce,
// window bookkeeping, coarse+fine merging, and live tail appends.
//
// No map, no stores: consumers hand in a `fetchWindow` (their endpoint) and an
// `onData` sink; every emission is a fresh array (safe for Svelte reactivity).

export interface TrackPoint {
	ts: number; // epoch ms
	lat: number;
	lng: number;
	speed: number; // km/h
	course: number; // degrees, 0 when unknown
	alt: number; // metres
}

export interface ZoomBracketRange {
	minZoom: number;
	maxZoom: number;
}

export interface LodResult {
	positions: TrackPoint[];
	detail: string;
}

/** The zoom the coarse overview is fetched at (level-0 LOD). */
export const COARSE_ZOOM = 4;

const INNER_WINDOW_MS = 24 * 60 * 60 * 1000;
const INNER_ADVANCE_MS = 6 * 60 * 60 * 1000;
// topUpTail re-syncs at least this much of the live edge each call — at
// COARSE_ZOOM, so the skeleton continuously re-thins to overview density as
// the pruned front advances past the raw tail. That re-thinning, plus fine
// detail living ONLY in the single retained inner window, is what bounds
// client memory on a long-lived page: O(overview) + O(one fine fetch) +
// O(fixes per poll tick), constant in session duration. A client-side point
// cap is a trap — one fine inner load can exceed any cap, and slicing then
// chops the old half of the track off the map (the removed MAX_LIVE_POINTS
// bug).
const TAIL_SYNC_MAX_AGE_MS = 60 * 60 * 1000;
// The newest sliver past the inner window is raw tail/appends — already the
// finest data there is — so a visible span reaching just beyond the window
// needs no refetch.
const COVERED_SLACK_MS = 60_000;

/** Index of the zoom bracket `zoom` falls into (bracket change → refetch). */
export function zoomBracket(layerConfig: ZoomBracketRange[], zoom: number): number {
	const idx = layerConfig.findIndex((l) => zoom < l.maxZoom);
	return idx === -1 ? layerConfig.length : idx;
}

/**
 * Time span of the track visible inside a lng/lat rect — SEGMENT-based, not
 * point-based: a long coarse segment can cross the view with both endpoints
 * outside (criss-crossing lines through a tight zoom), so a point-in-bounds
 * test misses it and its span never refines. Cohen–Sutherland outcodes: a
 * segment whose endpoints share an outside half-plane cannot cross the rect
 * (rejected); every other segment contributes both endpoint timestamps.
 * Conservative near corners — over-inclusion only widens the refine span.
 * Returns null when nothing is visible.
 */
export function visibleSpanTs(
	positions: TrackPoint[],
	rect: { west: number; south: number; east: number; north: number }
): { fromTs: number; toTs: number } | null {
	// MapLibre rect bounds are UNWRAPPED (world copies push west/east past ±180; a
	// rect over the antimeridian runs e.g. 175..185) while fixes carry canonical
	// lng — compared raw, a fix at −178 (≡ 182) read as far west of a 175..185
	// rect, so refinement went silently dead around the date line. Shift each lng
	// by k*360 into the rect-CENTRED half-turn [c−180, c+180): the rect half-span
	// is ≤180, so a fix inside the rect always lands inside, while a genuinely
	// west fix (rect 0..1, lng −5) stays west instead of wrapping the long way to
	// 355 — a plain [west, west+360) shift breaks that ordinary crossing.
	const c = (rect.west + rect.east) / 2;
	const wrapLng = (lng: number): number => {
		const d = (lng - c + 180) % 360;
		return c - 180 + (d < 0 ? d + 360 : d);
	};
	const code = (lng: number, lat: number): number =>
		(lng < rect.west ? 1 : 0) |
		(lng > rect.east ? 2 : 0) |
		(lat < rect.south ? 4 : 0) |
		(lat > rect.north ? 8 : 0);
	let lo = Infinity;
	let hi = -Infinity;
	let prevCode = 0;
	for (let i = 0; i < positions.length; i++) {
		const p = positions[i];
		const c = code(wrapLng(p.lng), p.lat);
		const segVisible = i > 0 && (c & prevCode) === 0;
		if (c === 0 || segVisible) {
			const from = segVisible ? positions[i - 1].ts : p.ts;
			if (from < lo) lo = from;
			if (p.ts > hi) hi = p.ts;
		}
		prevCode = c;
	}
	return lo === Infinity ? null : { fromTs: lo, toTs: hi };
}

/** Coarse skeleton outside [fromTs, toTs] + fine detail inside, time-ordered. */
export function mergePositions(
	coarse: TrackPoint[],
	fine: TrackPoint[],
	fromTs: number,
	toTs: number
): TrackPoint[] {
	const outside = coarse.filter((p) => p.ts < fromTs || p.ts > toTs);
	return [...outside, ...fine].sort((a, b) => a.ts - b.ts);
}

export class LodTrackLoader {
	private coarse: TrackPoint[] = [];
	private current: TrackPoint[] = [];
	// The last fine inner response and its merge bounds — retained so topUpTail
	// can re-derive `current` without downgrading the inner window.
	private fine: TrackPoint[] = [];
	private fineFromTs = 0;
	private fineToTs = 0;
	private detail = '';
	private innerFromTs = 0;
	private innerToTs = 0;
	private innerLoading = false;
	private loadedBracket = -1;
	private overviewCtl: AbortController | null = null;
	private innerCtl: AbortController | null = null;
	private tailCtl: AbortController | null = null;
	// Bumped by loadOverview: an inner/tail response captured under an older
	// generation belongs to the OLD window and is dropped on arrival. Aborting
	// alone is not enough — a response already past the network layer still runs
	// its .then and would overlay stale fine rows on the new skeleton.
	private generation = 0;
	private tailLoading = false;
	private tStartMs = 0;
	private tEndMs: number | null = null; // null = open-ended (live) → "now"
	// Freshest ts ever received from a FETCH (never from a WS append): where
	// topUpTail's gap fill resumes, so a WS/server outage span is re-covered.
	private lastServerTs = 0;

	constructor(
		private readonly opts: {
			layerConfig: ZoomBracketRange[];
			fetchWindow: (from: Date, to: Date, zoom: number, signal: AbortSignal) => Promise<LodResult>;
			onData: (positions: TrackPoint[], detail: string) => void;
		}
	) {}

	get positions(): TrackPoint[] {
		return this.current;
	}
	get isInnerLoading(): boolean {
		return this.innerLoading;
	}
	get hasOverview(): boolean {
		return this.coarse.length > 0;
	}

	private windowEndMs(): number {
		return this.tEndMs ?? Date.now();
	}

	private emit(): void {
		this.opts.onData(this.current, this.detail);
	}

	/** current = coarse skeleton with the fine window overlaid (fresh array). */
	private remerge(): void {
		this.current = this.fine.length
			? mergePositions(this.coarse, this.fine, this.fineFromTs, this.fineToTs)
			: [...this.coarse];
	}

	/**
	 * Load the coarse overview for [tStart, tEnd] (tEnd null = live, open-ended).
	 * Resolves with the positions (also emitted via onData); null when aborted by
	 * a newer call. Fetch errors propagate — the caller owns retry/error UI, and
	 * any previously loaded track is kept.
	 */
	async loadOverview(tStart: Date, tEnd: Date | null): Promise<TrackPoint[] | null> {
		this.tStartMs = tStart.getTime();
		this.tEndMs = tEnd ? tEnd.getTime() : null;
		this.overviewCtl?.abort();
		// A new window invalidates every in-flight inner/tail fetch (generation
		// bump — see the field) and aborts them so a doomed response stops
		// downloading.
		this.generation++;
		this.innerCtl?.abort();
		this.tailCtl?.abort();
		const ctl = new AbortController();
		this.overviewCtl = ctl;
		try {
			const res = await this.opts.fetchWindow(
				tStart,
				new Date(this.windowEndMs()),
				COARSE_ZOOM,
				ctl.signal
			);
			// The response replaces the skeleton wholesale — but on a live window WS
			// fixes may have arrived while this (re)fetch was in flight, and dropping
			// them steps the live marker back until the next fix. Keep every current
			// row newer than the response's own edge (all of them when it is empty).
			const lastPos = res.positions[res.positions.length - 1];
			const kept =
				this.tEndMs === null
					? this.current.filter((p) => p.ts > (lastPos ? lastPos.ts : -Infinity))
					: [];
			this.coarse = [...res.positions, ...kept];
			this.current = this.coarse;
			this.fine = [];
			this.fineFromTs = 0;
			this.fineToTs = 0;
			this.detail = res.detail;
			this.lastServerTs = lastPos ? lastPos.ts : this.tStartMs;
			this.loadedBracket = zoomBracket(this.opts.layerConfig, COARSE_ZOOM);
			this.innerFromTs = 0;
			this.innerToTs = 0;
			this.emit();
			return this.current;
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return null;
			throw e;
		}
	}

	/**
	 * Fetch the fine window around `cursorTs` at `zoom` and merge it over the
	 * coarse skeleton. Fire-and-forget; failures keep the current track (a
	 * transient blip must never drop what is already rendered).
	 */
	requestInner(cursorTs: number, zoom: number): void {
		this.requestWindow(cursorTs - INNER_WINDOW_MS, cursorTs + INNER_WINDOW_MS, zoom);
	}

	/**
	 * Viewport-driven refinement: ensure the time span visible on the map is
	 * loaded at `zoom`'s bracket. Without this, detail only ever followed the
	 * PLAYHEAD (one inner window around it plus the raw live tail), so zooming
	 * into any other part of the track showed the 8 km overview.
	 *
	 * Over-wide spans are clamped FIRST, anchored at the NEWEST end (the end a
	 * viewer of a live share looks at). On overlap with the retained fine
	 * window the request becomes the UNION of both spans at the FINER of both
	 * brackets: LOD levels nest (d_level), so a viewport request must never
	 * shrink the fine window nor downgrade its detail — clamping/covered-
	 * checking before the union did both, re-claiming a smaller or coarser
	 * window on every camera settle. The covered check runs against the FINAL
	 * request, so a giant span (clamped + unioned into what is already loaded)
	 * converges to a no-op instead of refetching per settle.
	 */
	requestVisible(fromTs: number, toTs: number, zoom: number): void {
		if (this.coarse.length === 0) return;
		let bracket = zoomBracket(this.opts.layerConfig, Math.round(zoom));
		const max = 2 * INNER_WINDOW_MS;
		if (toTs - fromTs > max) fromTs = toTs - max;
		if (this.innerToTs > this.innerFromTs && fromTs <= this.innerToTs && toTs >= this.innerFromTs) {
			fromTs = Math.min(fromTs, this.innerFromTs);
			toTs = Math.max(toTs, this.innerToTs);
			if (toTs - fromTs > max) fromTs = toTs - max; // still bounded after union
			bracket = Math.max(bracket, this.loadedBracket);
		}
		if (
			bracket <= this.loadedBracket &&
			fromTs >= this.innerFromTs &&
			toTs <= this.innerToTs + COVERED_SLACK_MS
		)
			return;
		const lc = this.opts.layerConfig;
		// The bracket's floor zoom: any zoom inside one bracket is the same LOD
		// tier server-side, and a fixed zoom keeps the request deterministic.
		this.requestWindow(fromTs, toTs, bracket < lc.length ? lc[bracket].minZoom : 24);
	}

	private requestWindow(fromTs: number, toTs: number, zoom: number): void {
		if (this.coarse.length === 0) return;
		this.innerCtl?.abort();
		const ctl = new AbortController();
		this.innerCtl = ctl;
		this.innerLoading = true;

		const z = Math.round(zoom);
		this.loadedBracket = zoomBracket(this.opts.layerConfig, z);
		const from = Math.max(this.tStartMs, fromTs);
		const to = Math.min(this.windowEndMs(), toTs);
		this.innerFromTs = from;
		this.innerToTs = to;
		const gen = this.generation;

		this.opts
			.fetchWindow(new Date(from), new Date(to), z, ctl.signal)
			.then((res) => {
				// A loadOverview since this fetch started: the response describes the
				// OLD window — merging it would overlay stale fine rows on the new
				// skeleton and claim a fine window the new overview never loaded.
				if (gen !== this.generation) return;
				// The response is authoritative only up to its own last row: keep any
				// (WS-appended) skeleton points the requested window covered but the
				// server doesn't have yet — the DB ingest trails the WS by its cadence.
				const lastPos = res.positions[res.positions.length - 1];
				this.fine = res.positions;
				this.fineFromTs = from;
				this.fineToTs = Math.min(to, lastPos ? lastPos.ts : from);
				this.remerge();
				this.detail = res.detail;
				if (lastPos && lastPos.ts > this.lastServerTs) this.lastServerTs = lastPos.ts;
				this.emit();
			})
			.catch(() => {
				// Aborted or transient failure — keep the current track. But the window
				// was claimed at request time: left standing, a failed fetch turns into
				// phantom coverage that excludes the span from refinement for the rest
				// of the session. Not when superseded — a newer request owns the claim.
				if (this.innerCtl === ctl) {
					this.innerFromTs = 0;
					this.innerToTs = 0;
				}
			})
			.finally(() => {
				if (this.innerCtl === ctl) this.innerLoading = false;
			});
	}

	/** During playback: pull the next inner window before the playhead leaves the
	 *  loaded one. */
	maybeAdvance(playheadTs: number, zoom: number): void {
		if (
			!this.innerLoading &&
			this.innerToTs < this.windowEndMs() &&
			playheadTs > this.innerToTs - INNER_ADVANCE_MS
		) {
			this.requestInner(playheadTs, zoom);
		}
	}

	isOutsideInner(ts: number): boolean {
		return ts < this.innerFromTs || ts > this.innerToTs;
	}

	/** Append a live fix (newest-only; out-of-order rejected). Emits onData. */
	appendLive(p: TrackPoint): boolean {
		const last = this.current[this.current.length - 1];
		if (last && p.ts <= last.ts) return false;
		this.current = [...this.current, p];
		// The skeleton too: every inner fetch rebuilds `current` from `coarse`, so
		// a fix held only in `current` vanished on the next scrub/play/zoom merge.
		const lastC = this.coarse[this.coarse.length - 1];
		if (!lastC || p.ts > lastC.ts) this.coarse = [...this.coarse, p];
		this.emit();
		return true;
	}

	/**
	 * Re-sync the live edge from the server: refetch (from, now] AT COARSE_ZOOM
	 * and splice it into the skeleton, keeping any WS appends newer than the
	 * response (the WS outruns the DB by the ingest lag). `from` = the older of
	 * (now - TAIL_SYNC_MAX_AGE_MS) and the freshest fetched ts, so the span the
	 * DB hadn't ingested at page load — and any WS/server outage — gets covered
	 * once it lands. COARSE_ZOOM is what keeps client memory constant on a
	 * long-lived page: the skeleton re-thins to overview density as the pruned
	 * front advances (the raw tail stays raw — the server's live tail is
	 * zoom-independent), and fine detail lives only in the retained inner
	 * window, never accreting in the skeleton. Fixed-window shares have no live
	 * edge: no-op.
	 */
	topUpTail(): void {
		if (this.tEndMs !== null || this.coarse.length === 0 || this.tailLoading) return;
		const nowMs = Date.now();
		const from = Math.max(this.tStartMs, Math.min(nowMs - TAIL_SYNC_MAX_AGE_MS, this.lastServerTs));
		this.tailCtl?.abort();
		const ctl = new AbortController();
		this.tailCtl = ctl;
		this.tailLoading = true;
		const gen = this.generation;
		this.opts
			.fetchWindow(new Date(from), new Date(nowMs), COARSE_ZOOM, ctl.signal)
			.then((res) => {
				// A loadOverview since this fetch started: splicing the old window's
				// tail into the new skeleton would corrupt it — drop the response.
				if (gen !== this.generation) return;
				const fresh = res.positions.filter((p) => p.ts > from);
				const respEnd = fresh.length ? fresh[fresh.length - 1].ts : from;
				this.coarse = [
					...this.coarse.filter((p) => p.ts <= from),
					...fresh,
					...this.coarse.filter((p) => p.ts > respEnd)
				];
				this.remerge();
				if (respEnd > this.lastServerTs) this.lastServerTs = respEnd;
				this.emit();
			})
			.catch(() => {
				/* aborted or transient failure — the next poll tick retries */
			})
			.finally(() => {
				if (this.tailCtl === ctl) this.tailLoading = false;
			});
	}

	destroy(): void {
		this.overviewCtl?.abort();
		this.innerCtl?.abort();
		this.tailCtl?.abort();
	}
}
