// What a page needs to follow a live device: which row it is, and the fly-by
// engine kept fed with its fixes. Route analysis and live delta share this, so
// the two cannot drift apart again.
import { derived, writable } from 'svelte/store';
import { browser } from '$app/environment';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import type { FlyByEngine } from '$lib/utils/flybyEngine';

interface DeviceRow {
	id: number;
	serverId?: number | string | null;
	name?: string;
}

/**
 * The followed device's row. `followDevice` is the live server's bare device id and
 * ids collide across servers, so the row must be the live server's. While that is
 * still unknown (`liveServerId` null) the first row with the id is taken.
 */
export function followedRow<T extends DeviceRow>(
	devices: readonly T[] | null | undefined,
	deviceId: number | null,
	serverId: number | string | null
): T | null {
	if (deviceId === null) return null;
	return (
		devices?.find((d) => d.id === deviceId && (serverId === null || d.serverId === serverId)) ??
		null
	);
}

/**
 * The followed device's name: its authorised row, else the socket's `devices` frame
 * (sent only on a status change, so most ids never arrive with one), else null for
 * the page to put its own last-resort text.
 */
export function followedName(
	row: DeviceRow | null,
	deviceId: number | null,
	liveDevices: Record<number, { name?: string }> | null | undefined
): string | null {
	if (deviceId === null) return null;
	return row?.name ?? liveDevices?.[deviceId]?.name ?? null;
}

export interface LiveFeedOptions {
	/** Feed while true; default true. Switching it off keeps the device being fed. */
	enabled?: boolean;
	/** The followed device changed while on; the fly-by is already reset. */
	onDeviceChange?: (device: number | null) => void;
}

type FeedBridge = Parameters<typeof liveBridge.set>[0];
type LiveSnapshot = Parameters<typeof LiveData.set>[0];

export interface LiveFeed {
	setEnabled(on: boolean): void;
	/** Subscribe and feed; returns the unsubscribe. Nothing is fed or called back before it. */
	start(): () => void;
}

/**
 * Feeds `fly` from the stores while enabled: reset when the followed device differs
 * from the one fed, seed once per live-bridge batch with that device's fixes, tick
 * with its position on every LiveData change. Subscribes only in `start()`, so a
 * callback never fires during the page's own init (its state may not exist yet).
 */
export function createLiveFeed(fly: FlyByEngine, opts: LiveFeedOptions = {}): LiveFeed {
	const enabled = writable(opts.enabled ?? true);
	const setEnabled = (on: boolean) => enabled.set(on);
	if (!browser) return { setEnabled, start: () => () => {} };

	let device: number | null = null;
	let seededSeq = 0;
	let prevFollow: number | null | undefined;
	let prevSeq: number | undefined;
	let prevLive: unknown;
	let prevOn = false;

	const inputs = derived([enabled, followDevice, liveBridge, LiveData], (v) => v);
	const handle = ([on, follow, bridge, live]: [
		boolean,
		number | null,
		FeedBridge,
		LiveSnapshot
	]) => {
		const followChanged = follow !== prevFollow || on !== prevOn;
		const seqChanged = bridge.seq !== prevSeq || followChanged;
		const liveChanged = live !== prevLive || followChanged;
		prevFollow = follow;
		prevSeq = bridge.seq;
		prevLive = live;
		prevOn = on;
		if (!on) return;
		if (follow !== device) {
			device = follow;
			fly.reset();
			seededSeq = 0;
			opts.onDeviceChange?.(device);
		}
		if (seqChanged && device !== null && bridge.seq !== seededSeq) {
			seededSeq = bridge.seq;
			fly.seed(bridge.positions.filter((p) => p.deviceId === device));
		}
		if (liveChanged && live && follow !== null) fly.tick(live.positions[follow]);
	};
	return {
		setEnabled,
		start: () => inputs.subscribe(handle)
	};
}
