import { derived, writable } from 'svelte/store';
import { followDevice, LiveData } from '$lib/stores/shared';
import { deviceRefKey } from '$lib/deviceRef';
import type { DeviceDetail } from '$lib/types';
import { POWER_ATTRS, type StoredPower } from '$lib/shared/powerAttrs';

/**
 * Per-device live detail for the map sidebar row (status, battery, identifier).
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
	/** keyed by deviceRefKey */
	byDevice: Record<string, DeviceDetail>;
	/** The phones' stored power readouts. */
	phones: StoredPower[];
}

const snapshot = writable<Snapshot>({ serverId: null, byDevice: {}, phones: [] });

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
		const body = (await res.json()) as {
			serverId: string | null;
			devices: DeviceDetail[];
			phones?: StoredPower[];
		};
		const byDevice: Record<string, DeviceDetail> = {};
		if (body.serverId) {
			for (const d of body.devices ?? []) {
				byDevice[deviceRefKey({ serverId: body.serverId, deviceId: d.deviceId })] = d;
			}
		}
		snapshot.set({ serverId: body.serverId ?? null, byDevice, phones: body.phones ?? [] });
	} catch {
		/* keep whatever the sidebar already has */
	}
}

type PowerField = (typeof POWER_ATTRS)[number][1];
type Power = Partial<Record<PowerField, { value: number | boolean; at: number }>>;

/** Per deviceRefKey the newest value the page has heard of, and its fix's time. */
const power = new Map<string, Power>();

/** Takes `value` unless a newer fix has spoken. */
function hear(key: string, field: PowerField, type: string, value: unknown, at: number): void {
	if (typeof value !== type || (type === 'number' && !isFinite(value as number))) return;
	let held = power.get(key);
	if (!held) power.set(key, (held = {}));
	// a clock ahead of ours must not shut out what follows
	const time = Math.min(at || 0, Date.now());
	if (time >= (held[field]?.at ?? 0)) held[field] = { value: value as number | boolean, at: time };
}

function blank(deviceId: number): DeviceDetail {
	return {
		deviceId,
		status: 'unknown',
		lastUpdate: null,
		uniqueId: null,
		battery: null,
		charging: null,
		supplyVolts: null,
		ignition: null
	};
}

/**
 * Snapshot merged with the live feed, keyed by deviceRefKey. The WS wins on
 * status and lastUpdate; of the power readout the value of the newest fix wins,
 * and a fix without one leaves the last.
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
	const byDevice: Record<string, DeviceDetail> = { ...$snap.byDevice };

	for (const [key, dev] of Object.entries($live.devices ?? {})) {
		const base = byDevice[key];
		if (!base && !dev.status) continue; // name-only frame — nothing to show yet
		byDevice[key] = {
			...(base ?? blank(dev.id)),
			status: dev.status ?? base?.status ?? 'unknown',
			lastUpdate: dev.lastUpdate ?? base?.lastUpdate ?? null
		};
	}

	for (const [key, d] of Object.entries($snap.byDevice)) {
		const at = Date.parse(d.fixTime ?? '');
		for (const [, field, type] of POWER_ATTRS) hear(key, field, type, d[field], at);
	}
	for (const p of $snap.phones) {
		const key = deviceRefKey(p);
		for (const [attr, field, type] of POWER_ATTRS)
			hear(key, field, type, p.values[attr]?.value, p.values[attr]?.at ?? 0);
	}
	for (const [key, pos] of Object.entries($live.positions ?? {})) {
		byDevice[key] ??= blank(pos.deviceId);
		const at = Date.parse(pos.fixTime ?? '');
		for (const [attr, field, type] of POWER_ATTRS)
			hear(key, field, type, pos.attributes?.[attr], at);
	}

	// Onto the devices something else already speaks of: a readout alone says no state.
	for (const [key, held] of power) {
		if (!byDevice[key]) continue;
		const values = Object.entries(held).map(([field, v]) => [field, v.value]);
		byDevice[key] = { ...byDevice[key], ...Object.fromEntries(values) };
	}

	return { serverId: $snap.serverId, byDevice };
});

/**
 * Whether the followed device's fixes come in: it has a position that is not the
 * stored one, and nothing says it is silent.
 */
export const followedLive = derived([followDevice, LiveData, snapshot], ([$key, $live, $snap]) => {
	const p = $key === null ? undefined : $live.positions?.[$key];
	if ($key === null || !p || p.stored) return false;
	const status = $live.devices?.[$key]?.status ?? $snap.byDevice[$key]?.status;
	return status !== 'offline' && status !== 'unknown';
});
