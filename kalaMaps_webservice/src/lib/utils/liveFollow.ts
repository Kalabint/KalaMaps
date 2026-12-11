// What a page needs to follow a live device: which row it is, and the fly-by
// engine kept fed with its fixes. Route analysis and live delta share this, so
// the two cannot drift apart again.
import { derived, writable } from 'svelte/store';
import { browser } from '$app/environment';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import { deviceRefKey } from '$lib/deviceRef';
import type { FlyByEngine } from '$lib/utils/flybyEngine';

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

export interface LiveFeedOptions {
	/** Feed while true; default true. Switching it off keeps the device being fed. */
	enabled?: boolean;
	/** The followed device changed while on; the fly-by is already reset. */
	onDeviceChange?: (device: string | null) => void;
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

	let device: string | null = null;
	let seededSeq = 0;
	let prevFollow: string | null | undefined;
	let prevSeq: number | undefined;
	let prevLive: unknown;
	let prevOn = false;

	const inputs = derived([enabled, followDevice, liveBridge, LiveData], (v) => v);
	const handle = ([on, follow, bridge, live]: [
		boolean,
		string | null,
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
			fly.seed(
				bridge.positions.filter(
					(p) => deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }) === device
				)
			);
		}
		if (liveChanged && live && follow !== null) fly.tick(live.positions[follow]);
	};
	return {
		setEnabled,
		start: () => inputs.subscribe(handle)
	};
}
