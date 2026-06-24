import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getEffectiveSetting } from '$lib/server/settings';

export interface KmDevice {
	id: number;
	name: string;
	disabled: boolean;
}

// Coverage is the device's demand: now-all (full
// history), now-window (rolling [now-window, now]), or disabled (off).
export type CoverageMode = 'all' | 'window' | 'disabled';

export interface KmDevicePolicy extends KmDevice {
	// device_id is unique only WITHIN a server; the real identity is (serverId, id).
	serverId: string;
	h3: boolean;
	mobista: boolean;
	coverage: CoverageMode;
	coverageDays: number | null; // window length when coverage === 'window'
}

interface DeviceRow {
	server_id?: string;
	device_id: string;
	name: string;
	disabled: boolean;
	h3_enabled?: boolean;
	mobista_enabled?: boolean;
	coverage_days?: number | null;
}

function rowToDevice(row: DeviceRow): KmDevice {
	return { id: parseInt(row.device_id), name: row.name, disabled: row.disabled };
}

export async function listDevices(): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		'SELECT device_id, name, disabled FROM km_devices ORDER BY device_id'
	);
	return r.rows.map(rowToDevice);
}

export async function listUserDevices(userId: number): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		`SELECT m.device_id, m.name, m.disabled
		 FROM km_devices m
		 JOIN km_device_access a
		   ON a.server_id = m.server_id AND a.device_id = m.device_id
		   AND a.user_id = $1 AND a.kind = 'allow'
		 WHERE NOT EXISTS (
		   SELECT 1 FROM km_device_access b
		   WHERE b.server_id = m.server_id AND b.device_id = m.device_id
		     AND b.user_id = $1 AND b.kind = 'block'
		 )
		 ORDER BY m.device_id`,
		[userId]
	);
	return r.rows.map(rowToDevice);
}

// The device identity is (serverId, deviceId): device_id is unique only
// within a server, so the same numeric id on two servers is two distinct
// devices. The read plane (authz, tile/replay queries) keys on this pair.
export interface DeviceRef {
	serverId: string;
	deviceId: number;
}

/** Composite key for set membership / client selection: "serverId:deviceId".
 * server_id is alnum/hex (no colon), so ':' is an unambiguous separator. */
export function deviceRefKey(ref: { serverId: string; deviceId: number }): string {
	return `${ref.serverId}:${ref.deviceId}`;
}

/**
 * Effective devices for a user = allow MINUS block (deny-overrides), as
 * (serverId, deviceId) pairs. The one place position-read authz resolves a
 * user's grant set (via authorizeDevices).
 */
export async function getUserDeviceRefs(userId: number): Promise<DeviceRef[]> {
	const r = await kmQuery<{ server_id: string; device_id: string }>(
		`SELECT server_id, device_id FROM km_device_access WHERE user_id = $1 AND kind = 'allow'
		 EXCEPT
		 SELECT server_id, device_id FROM km_device_access WHERE user_id = $1 AND kind = 'block'`,
		[userId]
	);
	return r.rows.map((row) => ({ serverId: row.server_id, deviceId: parseInt(row.device_id) }));
}

export async function getAllDeviceRefs(): Promise<DeviceRef[]> {
	const r = await kmQuery<{ server_id: string; device_id: string }>(
		'SELECT server_id, device_id FROM km_devices'
	);
	return r.rows.map((row) => ({ serverId: row.server_id, deviceId: parseInt(row.device_id) }));
}

/**
 * Replaces a user's ALLOW set with the given devices (admin UI). Scoped to
 * kind='allow' so KalaMaps-owned blocks are preserved; server_id is taken from
 * each device's km_devices row.
 */
export async function setUserDevices(userId: number, deviceIds: number[]): Promise<void> {
	await kmQuery(`DELETE FROM km_device_access WHERE user_id = $1 AND kind = 'allow'`, [userId]);
	if (deviceIds.length > 0) {
		await kmQuery(
			`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
			 SELECT d.server_id, $1, d.device_id, 'allow'
			 FROM km_devices d WHERE d.device_id = ANY($2::bigint[])
			 ON CONFLICT DO NOTHING`,
			[userId, deviceIds]
		);
	}
}

/** Set or clear a per-user block on a device (deny-override; non-admin only). */
export async function setUserDeviceBlock(
	userId: number,
	deviceId: number,
	blocked: boolean
): Promise<void> {
	if (blocked) {
		await kmQuery(
			`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
			 SELECT d.server_id, $1, d.device_id, 'block'
			 FROM km_devices d WHERE d.device_id = $2 ON CONFLICT DO NOTHING`,
			[userId, deviceId]
		);
	} else {
		await kmQuery(
			`DELETE FROM km_device_access WHERE user_id = $1 AND device_id = $2 AND kind = 'block'`,
			[userId, deviceId]
		);
	}
}

/**
 * Canonical km_devices upsert from a Traccar device list — the ONLY writer of the
 * registry from Traccar. A NEW device enters DISABLED (coverage off) until an operator
 * sets coverage; on CONFLICT only name + last_fixtime refresh. km_devices.disabled is the
 * operator's coverage decision and is NEVER written from Traccar's device flag. Both the
 * admin/scheduled sync and the per-user OIDC import funnel through here so the invariant
 * lives in one place (the divergence between the two paths was the disabled-clobber bug).
 */
export async function upsertDevices(
	serverId: string,
	devices: { id: number; name?: string; lastUpdate?: string | null }[]
): Promise<void> {
	if (devices.length === 0) return;
	await kmQuery(
		`INSERT INTO km_devices (server_id, device_id, name, disabled, last_fixtime)
		 SELECT $1, unnest($2::bigint[]), unnest($3::text[]), true, unnest($4::timestamptz[])
		 ON CONFLICT (server_id, device_id)
		 DO UPDATE SET name = EXCLUDED.name,
		               last_fixtime = COALESCE(EXCLUDED.last_fixtime, km_devices.last_fixtime)`,
		[
			serverId,
			devices.map((d) => d.id),
			devices.map((d) => d.name ?? `Device ${d.id}`),
			devices.map((d) => d.lastUpdate ?? null)
		]
	);
}

/**
 * OIDC-login device import: upsert the user's Traccar devices (canonical invariant via
 * upsertDevices) AND record the user's access grants. The grant write is this function's
 * distinct responsibility; the km_devices upsert is shared with the admin sync.
 */
export async function importDevicesForUser(
	userId: number,
	devices: { id: number; name?: string; lastUpdate?: string | null }[]
): Promise<void> {
	if (devices.length === 0) return;
	await upsertDevices('traccar', devices);
	await kmQuery(
		`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
		 SELECT 'traccar', $1, unnest($2::bigint[]), 'allow' ON CONFLICT DO NOTHING`,
		[userId, devices.map((d) => d.id)]
	);
}

/**
 * Sync one connection's device registry: pull /api/devices with the service
 * token and upsert km_devices keyed (server_id, device_id). Config-plane,
 * admin-initiated. Only the Traccar-sourced fields (name, disabled) are written;
 * KalaMaps-owned consent flags are left untouched. Returns the count.
 */
export async function syncServerDevices(
	serverId: string,
	apiUrl: string,
	serviceToken: string
): Promise<number> {
	const resp = await fetch(`${apiUrl.replace(/\/$/, '')}/devices`, {
		headers: { Authorization: `Bearer ${serviceToken}`, Accept: 'application/json' }
	});
	if (!resp.ok) throw new Error(`Traccar /devices failed: ${resp.status} ${resp.statusText}`);
	const body = (await resp.json()) as {
		id: number;
		name?: string;
		disabled?: boolean;
		lastUpdate?: string | null;
	}[];
	const devices = Array.isArray(body) ? body.filter((d) => d && typeof d.id === 'number') : [];
	if (devices.length === 0) return 0;
	// Admin/scheduled registry sync: name + last_fixtime (Traccar's lastUpdate) refresh;
	// new devices enter disabled, existing devices' coverage decision untouched. The
	// invariant + the SQL live in upsertDevices (shared with the OIDC-login import).
	await upsertDevices(serverId, devices);
	return devices.length;
}

/** Devices with their processing-consent flags; userId null = all devices. */
export async function listDevicePolicies(userId: number | null): Promise<KmDevicePolicy[]> {
	const r =
		userId === null
			? await kmQuery<DeviceRow>(
					`SELECT server_id, device_id, name, disabled, h3_enabled, mobista_enabled,
					        (EXTRACT(EPOCH FROM coverage_window) / 86400)::int AS coverage_days
					 FROM km_devices ORDER BY server_id, device_id`
				)
			: await kmQuery<DeviceRow>(
					`SELECT m.server_id, m.device_id, m.name, m.disabled, m.h3_enabled, m.mobista_enabled,
					        (EXTRACT(EPOCH FROM m.coverage_window) / 86400)::int AS coverage_days
					 FROM km_devices m
					 JOIN km_device_access a
					   ON a.server_id = m.server_id AND a.device_id = m.device_id
					   AND a.user_id = $1 AND a.kind = 'allow'
					 WHERE NOT EXISTS (
					   SELECT 1 FROM km_device_access b
					   WHERE b.server_id = m.server_id AND b.device_id = m.device_id
					     AND b.user_id = $1 AND b.kind = 'block'
					 )
					 ORDER BY m.server_id, m.device_id`,
					[userId]
				);
	return r.rows.map((row) => ({
		...rowToDevice(row),
		serverId: row.server_id!,
		h3: row.h3_enabled!,
		mobista: row.mobista_enabled!,
		coverage: row.disabled ? 'disabled' : row.coverage_days == null ? 'all' : 'window',
		coverageDays: row.coverage_days ?? null
	}));
}

export async function getProcessingFlags(
	serverId: string,
	deviceId: number
): Promise<{ h3: boolean; mobista: boolean } | null> {
	const r = await kmQuery<DeviceRow>(
		'SELECT h3_enabled, mobista_enabled FROM km_devices WHERE server_id = $1 AND device_id = $2',
		[serverId, deviceId]
	);
	if (r.rowCount === 0) return null;
	return { h3: r.rows[0].h3_enabled!, mobista: r.rows[0].mobista_enabled! };
}

export async function setProcessingFlag(
	serverId: string,
	deviceId: number,
	gate: 'h3' | 'mobista',
	enabled: boolean
): Promise<void> {
	const col = gate === 'h3' ? 'h3_enabled' : 'mobista_enabled';
	await kmQuery(`UPDATE km_devices SET ${col} = $3 WHERE server_id = $1 AND device_id = $2`, [
		serverId,
		deviceId,
		enabled
	]);
}

// Set the device's coverage demand. 'all' = full history (coverage_window NULL);
// 'window' = rolling last N days; 'disabled' = off. The loader/pruner reconcile
// to this on their next tick — this is the declarative demand, no job needed.
export async function setCoverage(
	serverId: string,
	deviceId: number,
	mode: CoverageMode
): Promise<void> {
	if (mode === 'disabled') {
		await kmQuery('UPDATE km_devices SET disabled = true WHERE server_id = $1 AND device_id = $2', [
			serverId,
			deviceId
		]);
	} else if (mode === 'all') {
		await kmQuery(
			'UPDATE km_devices SET disabled = false, coverage_window = NULL WHERE server_id = $1 AND device_id = $2',
			[serverId, deviceId]
		);
	} else {
		// window = a fixed rolling length, configurable via loader.coverage_window_days
		// (no per-device picker). Baked into coverage_window at set-time.
		const days =
			Math.floor(Number(await getEffectiveSetting('loader.coverage_window_days'))) || 180;
		await kmQuery(
			`UPDATE km_devices SET disabled = false, coverage_window = make_interval(days => $3)
			 WHERE server_id = $1 AND device_id = $2`,
			[serverId, deviceId, days]
		);
	}
}

/** server_id -> connection display name, for labelling multi-server device sections. */
export async function serverNames(): Promise<Record<string, string>> {
	const r = await kmQuery<{ server_id: string; name: string }>(
		'SELECT server_id, name FROM km_connections'
	);
	return Object.fromEntries(r.rows.map((x) => [x.server_id, x.name]));
}
