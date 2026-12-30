import { json, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import {
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	allowedDeviceIds,
	type RelayTarget
} from '$lib/shared/relayDb';
import type { DeviceDetail } from '$lib/types';
import { queryStoredPower } from '$lib/server/storage/lastFix';
import type { StoredPower } from '$lib/shared/powerAttrs';

/**
 * Load-time snapshot of the live device state the map sidebar shows beside the
 * name: connection status, last update, identifier, and the battery from each
 * device's last known position. What a device is called and what it is comes
 * with the device list (km_devices), not from here.
 *
 * Why a snapshot at all: the WS relay only carries CHANGES, so a device that
 * reports nothing during the session would render blank forever. Traccar's own
 * UI solves it the same way — REST list on load, WS patches after (the client
 * store merges the two; see $lib/stores/deviceInfo).
 *
 * Single-upstream, exactly like the relay: state comes from the viewer's
 * login-provenance Traccar and is tagged with that serverId, so the client
 * applies it only to that server's devices. The service token never leaves the
 * server; the payload is filtered to the viewer's device set.
 *
 * `phones` is for devices that send straight here, which no upstream knows: the
 * newest power readout their stored fixes hold (queryStoredPower).
 *
 * Both upstream reads are bounded and cache-backed:
 * - /devices is the full registry (one row per device, no history)
 * - /positions with NO params is Traccar's LATEST-position-per-device read
 *   (Condition.LatestPositions) — one row per device, never a history scan. The
 *   OOM rule is about `limit` on a history read; this call carries no `limit`
 *   and no range, and returns exactly one row per device.
 */

interface TraccarDeviceRow {
	id: number;
	status?: string;
	lastUpdate?: string | null;
	uniqueId?: string | null;
}

interface TraccarLatestPosition {
	deviceId: number;
	fixTime?: string;
	attributes?: Record<string, unknown>;
}

async function getJson<T>(target: RelayTarget, path: string, reqId: string): Promise<T[]> {
	try {
		const res = await fetch(`${target.restApiBase}${path}`, {
			headers: { Authorization: `Bearer ${target.serviceToken}`, Accept: 'application/json' }
		});
		if (!res.ok) {
			logger.warn(`API /api/devices/details [${reqId}]: upstream ${path} ${res.status}`);
			return [];
		}
		const body = await res.json();
		return Array.isArray(body) ? (body as T[]) : [];
	} catch (err) {
		logger.warn(`API /api/devices/details [${reqId}]: upstream ${path} failed`, {
			message: err instanceof Error ? err.message : String(err)
		});
		return [];
	}
}

/** Best-effort, as the upstream reads are. */
async function phonePower(user: App.Locals['user'], reqId: string): Promise<StoredPower[]> {
	try {
		const phones = await queryStoredPower();
		const allowed = new Map<string, Set<number> | null>();
		for (const id of new Set(phones.map((p) => p.serverId)))
			allowed.set(id, await allowedDeviceIds(id, user!.id, user!.isAdmin));
		return phones.filter((p) => allowed.get(p.serverId)?.has(p.deviceId) ?? user!.isAdmin);
	} catch (err) {
		logger.warn(`API /api/devices/details [${reqId}]: stored phone values failed`, {
			message: err instanceof Error ? err.message : String(err)
		});
		return [];
	}
}

const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);

export async function GET(event: RequestEvent) {
	const reqId = genReqId();
	const user = event.locals.user!;

	const phones = await phonePower(user, reqId);
	const target =
		(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
		(await resolveSoleTraccarRelay());
	// No live upstream for this viewer (local account, or no unambiguous
	// connection): the sidebar keeps its name-only rows.
	if (!target) return json({ serverId: null, devices: [], phones });

	const allowed = await allowedDeviceIds(target.serverId, user.id, user.isAdmin);
	const [rows, positions] = await Promise.all([
		getJson<TraccarDeviceRow>(target, '/devices', reqId),
		getJson<TraccarLatestPosition>(target, '/positions', reqId)
	]);

	const lastPos = new Map(positions.map((p) => [p.deviceId, p]));
	const devices: DeviceDetail[] = rows
		.filter((d) => allowed === null || allowed.has(d.id))
		.map((d) => {
			const attrs = lastPos.get(d.id)?.attributes ?? {};
			return {
				deviceId: d.id,
				status: d.status ?? 'unknown',
				lastUpdate: d.lastUpdate ?? null,
				uniqueId: d.uniqueId ?? null,
				fixTime: lastPos.get(d.id)?.fixTime ?? null,
				battery: num(attrs.batteryLevel),
				charging: typeof attrs.charge === 'boolean' ? attrs.charge : null,
				// Teltonika/OBD trackers report the vehicle supply as `power` (volts)
				// and their own backup cell as `battery` — the lead battery is `power`.
				supplyVolts: num(attrs.power),
				ignition: typeof attrs.ignition === 'boolean' ? attrs.ignition : null
			};
		});

	logger.debug(`API /api/devices/details [${reqId}]: ok`, {
		serverId: target.serverId,
		count: devices.length
	});
	return json({ serverId: target.serverId, devices, phones });
}
