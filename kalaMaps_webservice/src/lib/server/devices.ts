import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getEffectiveSetting } from '$lib/server/settings';
import type { DeviceRef } from '$lib/deviceRef';

export interface KmDevice {
	// device_id is unique only WITHIN a server; the real identity is (serverId, id).
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
	/**
	 * Last fix the loader recorded for this device, ISO string; null when it has
	 * never reported. The ARCHIVE-WIDE instant, not the last fix inside any query
	 * window — a device idle for a week still has one, and that date is the whole
	 * answer to "why is this device quiet".
	 *
	 * Read from km_devices.last_fixtime, which the loader maintains. Deriving it
	 * from km_pruned instead costs a full grouped scan: measured 1.14 s over many
	 * rows, against this page's 810 ms window query.
	 */
	lastFixtime: string | null;
	/**
	 * The tracker's identifier in Traccar (km_devices.unique_id), when one is known.
	 * The device search reads it beside the name, and the map's list shows it.
	 */
	uniqueId?: string;
}

// Coverage is the device's demand: now-all (full
// history), now-window (rolling [now-window, now]), or disabled (off).
export type CoverageMode = 'all' | 'window' | 'disabled';

export interface KmDevicePolicy extends KmDevice {
	h3: boolean;
	coverage: CoverageMode;
	coverageDays: number | null; // window length when coverage === 'window'
	/** A pending OsmAnd device with no fix time: the Devices page offers Dismiss (the server re-checks for data). */
	dismissable: boolean;
	/** km_devices.source: 'osmand' phones have no Traccar behind them. */
	source: string;
}

interface DeviceRow {
	server_id: string;
	device_id: string;
	name: string;
	disabled: boolean;
	h3_enabled?: boolean;
	unique_id?: string | null;
	coverage_days?: number | null;
	dismissable?: boolean;
	source?: string;
	last_fixtime?: string | Date | null;
}

function rowToDevice(row: DeviceRow): KmDevice {
	return {
		serverId: row.server_id,
		id: parseInt(row.device_id),
		name: row.name,
		disabled: row.disabled,
		...(row.unique_id ? { uniqueId: row.unique_id } : {}),
		lastFixtime:
			row.last_fixtime === null || row.last_fixtime === undefined
				? null
				: (row.last_fixtime instanceof Date
						? row.last_fixtime
						: new Date(row.last_fixtime)
					).toISOString()
	};
}

export async function listDevices(): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		'SELECT server_id, device_id, name, disabled, last_fixtime, unique_id FROM km_devices ORDER BY server_id, device_id'
	);
	return r.rows.map(rowToDevice);
}

/** The phones: devices that send over the OsmAnd protocol (Settings > Connections). */
export async function listPhones(): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		"SELECT server_id, device_id, name, disabled, last_fixtime, unique_id FROM km_devices WHERE source = 'osmand' ORDER BY server_id, device_id"
	);
	return r.rows.map(rowToDevice);
}

export async function listUserDevices(userId: number): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		`SELECT m.server_id, m.device_id, m.name, m.disabled, m.last_fixtime, m.unique_id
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
	return r.rows.map(rowToDevice);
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
 * Returns the rows this call CREATED (xmax = 0), so callers can offer the coverage
 * onboarding choice for exactly the devices that just entered disabled.
 */
export async function upsertDevices(
	serverId: string,
	devices: { id: number; name?: string; uniqueId?: string; lastUpdate?: string | null }[]
): Promise<{ id: number; name: string }[]> {
	if (devices.length === 0) return [];
	const r = await kmQuery<{ device_id: string; name: string; created: boolean }>(
		`INSERT INTO km_devices (server_id, device_id, name, unique_id, disabled, last_fixtime)
		 SELECT $1, unnest($2::bigint[]), unnest($3::text[]), unnest($4::text[]), true, unnest($5::timestamptz[])
		 ON CONFLICT (server_id, device_id)
		 DO UPDATE SET name = EXCLUDED.name,
		               unique_id = COALESCE(EXCLUDED.unique_id, km_devices.unique_id),
		               last_fixtime = COALESCE(EXCLUDED.last_fixtime, km_devices.last_fixtime)
		 RETURNING device_id, name, (xmax = 0) AS created`,
		[
			serverId,
			devices.map((d) => d.id),
			devices.map((d) => d.name ?? `Device ${d.id}`),
			devices.map((d) => d.uniqueId ?? null),
			devices.map((d) => d.lastUpdate ?? null)
		]
	);
	return r.rows
		.filter((row) => row.created)
		.map((row) => ({ id: parseInt(row.device_id), name: row.name }));
}

/**
 * OIDC-login device import: upsert the user's Traccar devices (canonical invariant via
 * upsertDevices) AND record the user's access grants. The grant write is this function's
 * distinct responsibility; the km_devices upsert is shared with the admin sync.
 * serverId is the login-provenance connection (the IdP's km_connections row) — devices
 * and grants land under the server the user logged in via.
 */
export async function importDevicesForUser(
	serverId: string,
	userId: number,
	devices: { id: number; name?: string; uniqueId?: string; lastUpdate?: string | null }[]
): Promise<void> {
	if (devices.length === 0) return;
	await upsertDevices(serverId, devices);
	await kmQuery(
		`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
		 SELECT $1, $2, unnest($3::bigint[]), 'allow' ON CONFLICT DO NOTHING`,
		[serverId, userId, devices.map((d) => d.id)]
	);
}

/**
 * Sync one connection's device registry: pull /api/devices with the service
 * token and upsert km_devices keyed (server_id, device_id). Config-plane,
 * admin-initiated. Only the Traccar-sourced fields (name, disabled) are written;
 * KalaMaps-owned consent flags are left untouched. Returns the total count plus
 * the devices this sync created (for the coverage onboarding prompt).
 */
export async function syncServerDevices(
	serverId: string,
	apiUrl: string,
	serviceToken: string
): Promise<{ total: number; created: { id: number; name: string }[] }> {
	const resp = await fetch(`${apiUrl.replace(/\/$/, '')}/devices`, {
		headers: { Authorization: `Bearer ${serviceToken}`, Accept: 'application/json' }
	});
	if (!resp.ok) throw new Error(`Traccar /devices failed: ${resp.status} ${resp.statusText}`);
	const body = (await resp.json()) as {
		id: number;
		name?: string;
		uniqueId?: string;
		disabled?: boolean;
		lastUpdate?: string | null;
	}[];
	const devices = Array.isArray(body) ? body.filter((d) => d && typeof d.id === 'number') : [];
	if (devices.length === 0) return { total: 0, created: [] };
	// Admin/scheduled registry sync: name + last_fixtime (Traccar's lastUpdate) refresh;
	// new devices enter disabled, existing devices' coverage decision untouched. The
	// invariant + the SQL live in upsertDevices (shared with the OIDC-login import).
	const created = await upsertDevices(serverId, devices);
	return { total: devices.length, created };
}

/** Devices with their processing-consent flags; userId null = all devices. */
export async function listDevicePolicies(userId: number | null): Promise<KmDevicePolicy[]> {
	const r =
		userId === null
			? await kmQuery<DeviceRow>(
					`SELECT server_id, device_id, name, disabled, h3_enabled, unique_id,
					        (EXTRACT(EPOCH FROM coverage_window) / 86400)::int AS coverage_days,
					        (source = 'osmand' AND disabled AND last_fixtime IS NULL) AS dismissable, source
					 FROM km_devices ORDER BY server_id, device_id`
				)
			: await kmQuery<DeviceRow>(
					`SELECT m.server_id, m.device_id, m.name, m.disabled, m.h3_enabled, m.unique_id,
					        (EXTRACT(EPOCH FROM m.coverage_window) / 86400)::int AS coverage_days, m.source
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
		coverage: row.disabled ? 'disabled' : row.coverage_days == null ? 'all' : 'window',
		coverageDays: row.coverage_days ?? null,
		dismissable: row.dismissable === true,
		source: row.source ?? 'traccar'
	}));
}

export async function getProcessingFlags(
	serverId: string,
	deviceId: number
): Promise<{ h3: boolean } | null> {
	const r = await kmQuery<DeviceRow>(
		'SELECT h3_enabled FROM km_devices WHERE server_id = $1 AND device_id = $2',
		[serverId, deviceId]
	);
	if (r.rowCount === 0) return null;
	return { h3: r.rows[0].h3_enabled! };
}

export async function setProcessingFlag(
	serverId: string,
	deviceId: number,
	gate: 'h3',
	enabled: boolean
): Promise<void> {
	const col = 'h3_enabled';
	await kmQuery(`UPDATE km_devices SET ${col} = $3 WHERE server_id = $1 AND device_id = $2`, [
		serverId,
		deviceId,
		enabled
	]);
}

/** Length of the rolling coverage window in days (loader.coverage_window_days, 180 when unset). */
export async function coverageWindowDays(): Promise<number> {
	return Math.floor(Number(await getEffectiveSetting('loader.coverage_window_days'))) || 180;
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
		const days = await coverageWindowDays();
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
