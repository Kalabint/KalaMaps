// What a page needs to follow a live device: which row it is, and the fly-by
// engine kept fed with its fixes. Route analysis and live delta share this, and
// the engine itself, so the two cannot drift apart and a switch between them
// keeps the route.
import { goneDevices } from '$lib/stores/devices';
import { derived, writable, get } from 'svelte/store';
import { browser } from '$app/environment';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import { liveServerId } from '$lib/stores/deviceInfo';
import { linkedFollow } from '$lib/utils/urlState';
import { deviceRefKey } from '$lib/deviceRef';
import { LIVE_TRAIL_MAX_AGE_MS } from '$lib/shared/liveTrail';
import { createFlyBy, type FlyByEngine, type FlyByOptions } from '$lib/utils/flybyEngine';
import { fetchBridge, OVERLAP_MS } from '$lib/utils/live/liveBackfill';
import { seedTrail } from '$lib/utils/live/dataProcessing';

let shared: FlyByEngine | null = null;
/** The engine of both live pages, created on first use. */
export const sharedFlyBy = (): FlyByEngine => (shared ??= createFlyBy());

interface DeviceRow {
	id: number;
	serverId?: number | string | null;
	name?: string;
}

/**
 * The followed device's row. `followDevice` is a deviceRefKey and ids collide
 * across servers, so the row is the one whose own (server, id) is that ref.
 */
export function followedRow<T extends DeviceRow>(
	devices: readonly T[] | null | undefined,
	follow: string | null
): T | null {
	if (follow === null) return null;
	return (
		devices?.find(
			(d) =>
				d.serverId != null &&
				deviceRefKey({ serverId: String(d.serverId), deviceId: d.id }) === follow
		) ?? null
	);
}

/**
 * The followed device's name: its authorised row, else the socket's `devices` frame
 * (sent only on a status change, so most ids never arrive with one), else null for
 * the page to put its own last-resort text.
 */
export function followedName(
	row: DeviceRow | null,
	follow: string | null,
	liveDevices: Record<string, { name?: string }> | null | undefined
): string | null {
	if (follow === null) return null;
	return row?.name ?? liveDevices?.[follow]?.name ?? null;
}

/**
 * Follow the device the URL names (`?device=server:id`), decided once: as soon as
 * the live server is known, or a position of the device is in the feed (without a
 * Traccar upstream no live server ever is). A device followed already, or by the
 * user before that, stays. A silent device is followed too: linkedFollow checks
 * the server, not the age of the fix. Returns the unsubscribe.
 */
export function followLinked(
	url: URL | undefined,
	devices: readonly { serverId: string; id: number }[]
): () => void {
	let decided = false;
	return derived([liveServerId, LiveData, followDevice], (v) => v).subscribe(
		([live, data, follow]) => {
			if (decided) return;
			const key = follow === null ? linkedFollow(url, devices, live, data.positions) : null;
			if (follow === null && key === null && live === null) return;
			decided = true;
			// `devices` is the list of the page's arrival.
			if (key !== null && !get(goneDevices).has(key)) followDevice.set(key);
		}
	);
}

export interface LiveFeedOptions {
	/** Feed while true; default true. Switching it off keeps the device being fed. */
	enabled?: boolean;
	/** The statistics this page's corridor asks for (flybyEngine's attach). */
	statsBody?: FlyByOptions['statsBody'];
	/** The engine was reset: another device, or a held trail too old to carry on. */
	onDeviceChange?: (device: string | null) => void;
}

type FeedBridge = Parameters<typeof liveBridge.set>[0];
type LiveSnapshot = Parameters<typeof LiveData.set>[0];
type FeedInputs = [boolean, string | null, FeedBridge, LiveSnapshot];

/** The longest ticks wait for the held trail's backfill. */
export const HOLD_MS = 5_000;
/** The same with nothing held: shorter, nothing being on screen yet. */
export const HOLD_FIRST_MS = 1_500;

export interface LiveFeed {
	setEnabled(on: boolean): void;
	/** Subscribe and feed; returns the stop. Nothing is fed or called back before it. */
	start(): () => void;
}

/**
 * Feeds `fly` from the stores while enabled. On start, on a device change and on
 * being switched on again it asks /api/live-bridge for the followed device's
 * fixes since the newest held one; then it seeds once per later live-bridge
 * batch and ticks with the device's position on every LiveData change. The engine
 * is reset when the followed device differs from the one it holds, or what it
 * holds is older than LIVE_TRAIL_MAX_AGE_MS. Subscribes only in `start()`, so a
 * callback never fires during the page's own init (its state may not exist yet).
 *
 * While the request runs, ticks and batches wait. A newer fix placed first would
 * join a held trail by a straight line and squeeze what the answer brings in
 * front of it; with nothing held it would be the axis' zero, and the history
 * before it negative.
 */
export function createLiveFeed(fly: FlyByEngine, opts: LiveFeedOptions = {}): LiveFeed {
	const enabled = writable(opts.enabled ?? true);
	const setEnabled = (on: boolean) => enabled.set(on);
	if (!browser) return { setEnabled, start: () => () => {} };

	let prevFollow: string | null | undefined;
	let prevSeq: number | undefined;
	let prevLive: unknown;
	let prevOn = false;
	let inputsNow: FeedInputs;
	let holding = false;
	let request: AbortController | null = null;
	let detach: (() => void) | null = null;

	const inputs = derived([enabled, followDevice, liveBridge, LiveData], (v) => v as FeedInputs);
	const isOf = (ref: string) => (p: { serverId: string; deviceId: number }) =>
		deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }) === ref;

	function drop(): void {
		request?.abort();
		request = null;
		holding = false;
	}

	function release(): void {
		if (!holding) return;
		holding = false;
		handle(inputsNow);
	}

	async function backfill(ref: string): Promise<void> {
		const ctl = (request = new AbortController());
		const held = fly.newestT;
		holding = true;
		const from = held === null ? '' : `&from=${Math.floor(held - OVERLAP_MS)}`;
		const timer = setTimeout(release, held === null ? HOLD_FIRST_MS : HOLD_MS);
		try {
			const { positions } = await fetchBridge(
				`?device=${encodeURIComponent(ref)}${from}`,
				ctl.signal
			);
			if (ctl.signal.aborted) return;
			const mine = positions.filter(isOf(ref));
			if (!mine.length) return;
			fly.seed(mine);
			seedTrail(mine);
		} catch {
			// The held trail stays; the socket and liveBackfill's recoveries go on.
		} finally {
			clearTimeout(timer);
			if (request === ctl) release();
		}
	}

	/** (Re)start on the followed device: reset if need be, attach, ask for the gap. */
	function begin(follow: string | null, seq: number): void {
		const held = fly.newestT;
		if (follow !== fly.device || (held !== null && Date.now() - held > LIVE_TRAIL_MAX_AGE_MS)) {
			fly.reset();
			fly.device = follow;
			opts.onDeviceChange?.(follow);
		}
		detach = fly.attach(opts.statsBody);
		// A batch already published can be old, and would leave a hole before it.
		prevSeq = seq;
		prevLive = undefined;
		if (follow !== null) void backfill(follow);
	}

	function handle(v: FeedInputs): void {
		inputsNow = v;
		const [on, follow, bridge, live] = v;
		const restarted = follow !== prevFollow || on !== prevOn;
		prevFollow = follow;
		prevOn = on;
		if (restarted) {
			drop();
			detach?.();
			detach = null;
			if (on) begin(follow, bridge.seq);
		}
		if (!on || holding || follow === null) return;
		if (bridge.seq !== prevSeq) {
			prevSeq = bridge.seq;
			fly.seed(bridge.positions.filter(isOf(follow)));
		}
		if (live !== prevLive) {
			prevLive = live;
			// A stored place is no fix of the way: the trail would join it to the first live one.
			const p = live?.positions[follow];
			if (p && !p.stored) fly.tick(p);
		}
	}

	return {
		setEnabled,
		start() {
			const unsubscribe = inputs.subscribe(handle);
			return () => {
				unsubscribe();
				drop();
				detach?.();
				detach = null;
				prevOn = false;
				prevFollow = undefined;
			};
		}
	};
}
