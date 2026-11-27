import { derived, writable } from 'svelte/store';
import { LiveData } from '$lib/stores/shared';
import type { DeviceDetail } from '$lib/types';

/**
 * Per-device live detail for the map sidebar row (status, battery, the
 * descriptive Traccar fields).
 *
 * Two sources, one merge: /api/devices/details is the load-time snapshot (the
 * WS carries only CHANGES, so without it a quiet device would render blank),
 * and the relay feed patches it as frames arrive — Traccar's own UI is built
 * the same way. The snapshot's serverId is carried through so the sidebar
 * applies this only to that upstream's devices: device ids collide across
 * servers, and the live plane is single-upstream.
 */

interface Snapshot {
	serverId: string | null;
	byDevice: Record<number, DeviceDetail>;
}

const snapshot = writable<Snapshot>({ serverId: null, byDevice: {} });

/**
 * The server the live feed comes from, null until the snapshot has loaded. Device
 * ids collide across servers; the live plane's id -> device lookups take only this
 * server's devices.
 */
export const liveServerId = derived(snapshot, ($s) => $s.serverId);

let inflight: Promise<void> | null = null;

/** Fetch the snapshot (map load). Best-effort: a failure leaves name-only rows. Concurrent calls share one fetch. */
export function loadDeviceDetails(): Promise<void> {
	return (inflight ??= fetchDetails().finally(() => (inflight = null)));
}

async function fetchDetails(): Promise<void> {
	try {
		const res = await fetch('/api/devices/details');
		if (!res.ok) return;
		const body = (await res.json()) as { serverId: string | null; devices: DeviceDetail[] };
		const byDevice: Record<number, DeviceDetail> = {};
		for (const d of body.devices ?? []) byDevice[d.deviceId] = d;
		snapshot.set({ serverId: body.serverId ?? null, byDevice });
	} catch {
		/* keep whatever the sidebar already has */
	}
}

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);

function blank(deviceId: number): DeviceDetail {
	return {
		deviceId,
		status: 'unknown',
		lastUpdate: null,
		uniqueId: null,
		phone: null,
		model: null,
		contact: null,
		category: null,
		battery: null,
		charging: null,
		supplyVolts: null,
		ignition: null
	};
}

/**
 * Snapshot merged with the live feed, keyed by Traccar device id. The WS wins on
 * every field it carries: a device frame updates status/lastUpdate, a position
 * frame updates the power readout.
 *
 * `lastUpdate` is owned by the DEVICE frame alone, deliberately: it is Traccar's
 * receive wall-clock (BaseProtocolDecoder calls updateDevice(id, ONLINE, new Date())
 * on every decoded message, position-carrying or not, and broadcasts it), so it is
 * monotonic and means "last heard from". A position's `fixTime` does not: a tracker
 * replaying a buffered log uploads old fixtimes that climb FASTER than wall-clock,
 * so basing the age on fixTime made the sidebar counter run backwards for the length
 * of the burst -- and painted an actively-uploading device stale. Same skew the
 * loader detects as a late upload (loader.py late_upload_span).
 */
export const deviceInfo = derived([snapshot, LiveData], ([$snap, $live]) => {
	const byDevice: Record<number, DeviceDetail> = { ...$snap.byDevice };

	for (const [id, dev] of Object.entries($live.devices ?? {})) {
		const deviceId = Number(id);
		const base = byDevice[deviceId];
		if (!base && !dev.status) continue; // name-only frame — nothing to show yet
		byDevice[deviceId] = {
			...(base ?? blank(deviceId)),
			status: dev.status ?? base?.status ?? 'unknown',
			lastUpdate: dev.lastUpdate ?? base?.lastUpdate ?? null
		};
	}

	for (const [id, pos] of Object.entries($live.positions ?? {})) {
		const deviceId = Number(id);
		const attrs = pos.attributes ?? {};
		const base = byDevice[deviceId] ?? blank(deviceId);
		byDevice[deviceId] = {
			...base,
			battery: numOrNull(attrs.batteryLevel) ?? base.battery,
			charging: typeof attrs.charge === 'boolean' ? attrs.charge : base.charging,
			supplyVolts: numOrNull(attrs.power) ?? base.supplyVolts,
			ignition: typeof attrs.ignition === 'boolean' ? attrs.ignition : base.ignition
		};
	}

	return { serverId: $snap.serverId, byDevice };
});
