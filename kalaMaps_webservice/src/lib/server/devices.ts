import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { getEffectiveSetting } from '$lib/server/settings';
import type { DeviceRef } from '$lib/deviceRef';
import { logger } from '$lib/logger';
import { isImportId } from '$lib/shared/trackImport';
import { endSharesWithoutRight } from '$lib/server/security/shareToken';
import { publishShareChange } from '$lib/shared/shareBus';
import { publishListChange } from '$lib/shared/pushBus';
import {
	DEVICE_FIELDS,
	type DeviceDetailValues,
	type DeviceFieldKey
} from '$lib/shared/deviceFields';

export interface KmDevice extends DeviceDetailValues {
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
	/** Fields changed here, which the sync leaves alone; absent when there is none. */
	edited?: DeviceFieldKey[];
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
	/** km_devices.source: 'osmand' phones and 'import' (tracks from files) have no Traccar. */
	source: string;
}

/** A row of a device list; detailColumns adds the details, each under its own name. */
interface DeviceRow extends Partial<Record<Exclude<DeviceFieldKey, 'name'>, string | null>> {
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
	edited?: string[] | null;
}

const DETAILS = DEVICE_FIELDS.map((f) => f.key).filter((k) => k !== 'name');
/** The listed details out of `attributes` (under a table alias), never the object itself. */
const detailColumns = (alias = '') =>
	[
		...DETAILS.map((k) => `${alias}attributes->>'${k}' AS ${k}`),
		`${alias}attributes->'edited' AS edited`
	].join(', ');

function rowToDevice(row: DeviceRow): KmDevice {
	return {
		serverId: row.server_id,
		id: parseInt(row.device_id),
		name: row.name,
		disabled: row.disabled,
		...(row.unique_id && !isImportId(row.unique_id) ? { uniqueId: row.unique_id } : {}),
		...Object.fromEntries(DETAILS.filter((k) => row[k]).map((k) => [k, row[k]])),
		...(row.edited?.length ? { edited: row.edited as DeviceFieldKey[] } : {}),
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
		`SELECT server_id, device_id, name, disabled, last_fixtime, unique_id, ${detailColumns()}
		 FROM km_devices ORDER BY server_id, device_id`
	);
	return r.rows.map(rowToDevice);
}

/** How many phones there are: devices that send over the OsmAnd protocol. */
export async function countPhones(): Promise<number> {
	const r = await kmQuery<{ n: string }>(
		"SELECT count(*) AS n FROM km_devices WHERE source = 'osmand'"
	);
	return parseInt(r.rows[0].n);
}

export async function listUserDevices(userId: number): Promise<KmDevice[]> {
	const r = await kmQuery<DeviceRow>(
		`SELECT m.server_id, m.device_id, m.name, m.disabled, m.last_fixtime, m.unique_id,
		        ${detailColumns('m.')}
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
 * kind='allow' so KalaMaps-owned blocks are preserved; a pair without a km_devices
 * row gets no grant.
 */
export async function setUserDevices(userId: number, devices: DeviceRef[]): Promise<void> {
	await kmQuery(`DELETE FROM km_device_access WHERE user_id = $1 AND kind = 'allow'`, [userId]);
	if (devices.length > 0) {
		await kmQuery(
			`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
			 SELECT d.server_id, $1, d.device_id, 'allow'
			 FROM km_devices d
			 WHERE (d.server_id, d.device_id) IN (
			 	SELECT s, n FROM unnest($2::text[], $3::bigint[]) AS pairs(s, n))
			 ON CONFLICT DO NOTHING`,
			[userId, devices.map((d) => d.serverId), devices.map((d) => d.deviceId)]
		);
	}
	await endSharesWithoutRight(userId);
	publishListChange();
}

/** Set or clear a per-user block on a device (deny-override; non-admin only). */
export async function setUserDeviceBlock(
	userId: number,
	{ serverId, deviceId }: DeviceRef,
	blocked: boolean
): Promise<void> {
	if (blocked) {
		await kmQuery(
			`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
			 SELECT d.server_id, $1, d.device_id, 'block'
			 FROM km_devices d WHERE d.server_id = $2 AND d.device_id = $3 ON CONFLICT DO NOTHING`,
			[userId, serverId, deviceId]
		);
	} else {
		await kmQuery(
			`DELETE FROM km_device_access
			 WHERE user_id = $1 AND server_id = $2 AND device_id = $3 AND kind = 'block'`,
			[userId, serverId, deviceId]
		);
	}
	await endSharesWithoutRight(userId);
	publishListChange();
}

/** A device as Traccar's /devices answers it; the sync takes these keys. */
export type TraccarDevice = {
	id: number;
	uniqueId?: string;
	lastUpdate?: string | null;
} & Partial<Record<DeviceFieldKey, string | null>>;

const SYNCED = DEVICE_FIELDS.filter((f) => f.sync);

/** Traccar's value as the column holds it: cut to length, none when blank. */
function traccarValue(d: TraccarDevice, key: DeviceFieldKey, max: number): string | null {
	const v = d[key]?.trim().slice(0, max) || null;
	return key === 'name' ? (v ?? `Device ${d.id}`) : v;
}

/**
 * Canonical km_devices upsert from a Traccar device list — the ONLY writer of the
 * registry from Traccar. A NEW device enters DISABLED (coverage off) until an operator
 * sets coverage; on CONFLICT only identifier, last_fixtime and the synced details nobody
 * changed here (attributes.edited) refresh; a device of another source keeps its own.
 * km_devices.disabled is the operator's coverage decision and is NEVER written from
 * Traccar's device flag. Both the admin/scheduled sync and the per-user OIDC import
 * funnel through here so the invariant lives in one place (the divergence between the
 * two paths was the disabled-clobber bug).
 * A device the admin DELETED is skipped: its (server_id, device_id) marker in
 * km_deleted_devices filters the insert itself (not a pre-check, so a sync racing a
 * delete cannot re-create the row), and a marked device is never refreshed either —
 * the deletion is final until an admin lifts the marker.
 * Returns the rows this call CREATED (xmax = 0), so callers can offer the coverage
 * onboarding choice for exactly the devices that just entered disabled.
 */
export async function upsertDevices(
	serverId: string,
	devices: TraccarDevice[]
): Promise<{ id: number; name: string }[]> {
	if (devices.length === 0) return [];
	const columns = SYNCED.map((f) => f.key).join(', ');
	const details = SYNCED.map((f) => f.key).filter((k) => k !== 'name');
	/** The fields changed here, as text[]. */
	const edited = `ARRAY(SELECT jsonb_array_elements_text(km_devices.attributes->'edited'))`;
	const r = await kmQuery<{ device_id: string; name: string; created: boolean }>(
		`INSERT INTO km_devices (server_id, device_id, unique_id, disabled, last_fixtime, name, attributes)
		 SELECT $1, ids.id, ids.unique_id, true, ids.last_update, ids.name,
		        jsonb_strip_nulls(jsonb_build_object(${details.map((k) => `'${k}', ids.${k}`).join(', ')}))
		 FROM unnest($2::bigint[], $3::text[], $4::timestamptz[],
		             ${SYNCED.map((_, i) => `$${i + 5}::text[]`).join(', ')})
		 	AS ids(id, unique_id, last_update, ${columns})
		 WHERE NOT EXISTS (
		 	SELECT 1 FROM km_deleted_devices m
		 	WHERE m.server_id = $1 AND m.device_id = ids.id)
		 ON CONFLICT (server_id, device_id)
		 DO UPDATE SET name = CASE WHEN km_devices.source = 'traccar'
		                            AND NOT coalesce(km_devices.attributes->'edited' ? 'name', false)
		                           THEN EXCLUDED.name ELSE km_devices.name END,
		               -- the synced keys not changed here are replaced, so one Traccar has
		               -- emptied goes; every other key stays
		               attributes = CASE WHEN km_devices.source = 'traccar'
		                 THEN (km_devices.attributes - ARRAY(SELECT k FROM unnest('{${details.join()}}'::text[]) k
		                                                     WHERE k <> ALL(${edited})))
		                      || (EXCLUDED.attributes - ${edited})
		                 ELSE km_devices.attributes END,
		               unique_id = COALESCE(EXCLUDED.unique_id, km_devices.unique_id),
		               last_fixtime = COALESCE(EXCLUDED.last_fixtime, km_devices.last_fixtime)
		 RETURNING device_id, name, (xmax = 0) AS created`,
		[
			serverId,
			devices.map((d) => d.id),
			devices.map((d) => d.uniqueId ?? null),
			devices.map((d) => d.lastUpdate ?? null),
			...SYNCED.map((f) => devices.map((d) => traccarValue(d, f.key, f.max)))
		]
	);
	publishListChange();
	return r.rows
		.filter((row) => row.created)
		.map((row) => ({ id: parseInt(row.device_id), name: row.name }));
}

/**
 * OIDC-login device import: upsert the user's Traccar devices (canonical invariant via
 * upsertDevices) AND record the user's access grants. The grant write is this function's
 * distinct responsibility; the km_devices upsert is shared with the admin sync.
 * serverId is the login-provenance connection (the IdP's km_connections row) — devices
 * and grants land under the server the user logged in via. Grants are taken from
 * km_devices: a device deleted here has no row, and naming it would fail them all.
 */
export async function importDevicesForUser(
	serverId: string,
	userId: number,
	devices: TraccarDevice[]
): Promise<void> {
	if (devices.length === 0) return;
	await upsertDevices(serverId, devices);
	await kmQuery(
		`INSERT INTO km_device_access (server_id, user_id, device_id, kind)
		 SELECT d.server_id, $2::bigint, d.device_id, 'allow'
		 FROM km_devices d WHERE d.server_id = $1 AND d.device_id = ANY($3::bigint[])
		 ON CONFLICT DO NOTHING`,
		[serverId, userId, devices.map((d) => d.id)]
	);
	publishListChange();
}

/**
 * Sync one connection's device registry: pull /api/devices with the service
 * token and upsert km_devices keyed (server_id, device_id). Config-plane,
 * admin-initiated. Only what upsertDevices takes is written; KalaMaps-owned consent
 * flags are left untouched. `only` narrows to one device. Returns the total count plus
 * the devices this sync created (for the coverage onboarding prompt).
 */
export async function syncServerDevices(
	serverId: string,
	apiUrl: string,
	serviceToken: string,
	only?: number
): Promise<{ total: number; created: { id: number; name: string }[] }> {
	const query = only === undefined ? '' : `?id=${only}`;
	const resp = await fetch(`${apiUrl.replace(/\/$/, '')}/devices${query}`, {
		headers: { Authorization: `Bearer ${serviceToken}`, Accept: 'application/json' }
	});
	if (!resp.ok) throw new Error(`Traccar /devices failed: ${resp.status} ${resp.statusText}`);
	const body = (await resp.json()) as TraccarDevice[];
	const devices = Array.isArray(body)
		? body.filter((d) => d && typeof d.id === 'number' && (only === undefined || d.id === only))
		: [];
	if (devices.length === 0) return { total: 0, created: [] };
	// Admin/scheduled registry sync: new devices enter disabled, existing devices'
	// coverage decision untouched. The invariant + the SQL live in upsertDevices
	// (shared with the OIDC-login import).
	const created = await upsertDevices(serverId, devices);
	return { total: devices.length, created };
}

/** Fills one device from its connection at once; without one, or unanswered, nothing. */
export async function syncDevice(serverId: string, deviceId: number): Promise<void> {
	const r = await kmQuery<{ api_url: string; service_token: string }>(
		`SELECT api_url, service_token FROM km_connections
		 WHERE server_id = $1 AND enabled AND api_url IS NOT NULL AND service_token IS NOT NULL`,
		[serverId]
	);
	const c = r.rows[0];
	if (!c) return;
	try {
		await syncServerDevices(serverId, c.api_url, c.service_token, deviceId);
	} catch (err) {
		logger.warn('device sync failed', {
			server: serverId,
			message: err instanceof Error ? err.message : String(err)
		});
	}
}

/** Devices with their processing-consent flags; userId null = all devices. */
export async function listDevicePolicies(userId: number | null): Promise<KmDevicePolicy[]> {
	const r =
		userId === null
			? await kmQuery<DeviceRow>(
					`SELECT server_id, device_id, name, disabled, h3_enabled, unique_id, last_fixtime,
					        (EXTRACT(EPOCH FROM coverage_window) / 86400)::int AS coverage_days,
					        (source = 'osmand' AND disabled AND last_fixtime IS NULL) AS dismissable, source,
					        ${detailColumns()}
					 FROM km_devices ORDER BY server_id, device_id`
				)
			: await kmQuery<DeviceRow>(
					`SELECT m.server_id, m.device_id, m.name, m.disabled, m.h3_enabled, m.unique_id, m.last_fixtime,
					        (EXTRACT(EPOCH FROM m.coverage_window) / 86400)::int AS coverage_days, m.source,
					        ${detailColumns('m.')}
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
	publishListChange();
}

/** server_id -> connection display name, for labelling multi-server device sections. */
export async function serverNames(): Promise<Record<string, string>> {
	const r = await kmQuery<{ server_id: string; name: string }>(
		'SELECT server_id, name FROM km_connections'
	);
	return Object.fromEntries(r.rows.map((x) => [x.server_id, x.name]));
}

// ── delete a device ────────────────────────────────────────────────────────────

/**
 * Rows deleted per table by deleteDevice. km_jobs_cancelled counts jobs the device
 * referenced that were cancelled (queued) or asked to stop (running), not deleted.
 * The device's big tables and the loader/pruner cursors are NOT in here: they are
 * purged by the worker after this transaction (see deleteDevice).
 */
export interface DeleteDeviceCounts {
	km_jobs_cancelled: number;
	km_device_access: number;
	km_share_tokens: number;
	km_devices: number;
}

export interface DeleteDeviceResult {
	name: string;
	/** km_devices.source at deletion: 'traccar', 'osmand' or 'import'. */
	source: string;
	deleted: DeleteDeviceCounts;
	/** The loader still owes the device's km_positions / km_pruned purge. */
	purge: 'pending';
}

/**
 * Delete a device for good. This SHORT transaction locks the registry row, cancels
 * its queued/running jobs the way the Jobs page cancels them (queued -> cancelled,
 * running -> cancel_requested, the job row stays), deletes the device's access grants
 * and share tokens, deletes the km_devices row and writes the deleted-device marker
 * with purged_at NULL, so a Traccar sync (upsertDevices) or an OsmAnd
 * auto-registration does not bring it back while the source still has it. Traccar
 * itself is never written to.
 *
 * The device's raw and archive rows are deliberately NOT deleted here: one device can
 * hold tens of millions of km_positions and km_pruned rows, and one transaction that
 * deleted them all would hold row locks and the WAL for the length of the request,
 * blocking the loader and the pruner on the device row. Instead the loader's
 * reconcile_deleted takes each marker whose purged_at is NULL and purges the device's
 * km_positions and km_pruned rows in capped ctid batches, one commit per tick,
 * dropping its km_loader_state / km_pruner_state rows and
 * stamping purged_at once both tables are empty. The h3 tables are the ingestor's:
 * deleting the km_devices row takes the device out of the ingestor's desired set
 * (h3_enabled and not disabled), and its reconcile_dropped frees the cursor and
 * queues the remake of the device-blind aggregates. For an OsmAnd device the id
 * sequence is also lifted, so the id is never handed to another phone (the same rule
 * as dismissPhone).
 *
 * Returns null when the device is unknown (already deleted, or never existed).
 */
export async function deleteDevice(
	serverId: string,
	deviceId: number,
	actor: { id: number | null }
): Promise<DeleteDeviceResult | null> {
	const done = await kmTransaction<DeleteDeviceResult | null>(async (db) => {
		const dev = await db.query(
			'SELECT name, source, unique_id FROM km_devices WHERE server_id = $1 AND device_id = $2 FOR UPDATE',
			[serverId, deviceId]
		);
		if (dev.rowCount === 0) return null;
		const { name } = dev.rows[0] as { name: string };
		const source = (dev.rows[0] as { source: string }).source;
		const uniqueId = (dev.rows[0] as { unique_id: string | null }).unique_id;
		const deleted: DeleteDeviceCounts = {
			km_jobs_cancelled: 0,
			km_device_access: 0,
			km_share_tokens: 0,
			km_devices: 0
		};

		// Cancel the device's queued/running jobs. Same cooperative shape as
		// jobs.cancelJob (the row is never deleted): a job references the device in
		// params.device_ids and may pin it with params.server_id; an unpinned job runs
		// against every connection, so it matches too (the loader's coalesce rule).
		const jobs = await db.query(
			`UPDATE km_jobs SET
			   status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
			   finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END
			 WHERE status IN ('queued', 'running')
			   AND params->'device_ids' @> to_jsonb($2::bigint)
			   AND coalesce(params->>'server_id', $1) = $1`,
			[serverId, deviceId]
		);
		deleted.km_jobs_cancelled = jobs.rowCount ?? 0;

		// Drawn from the device's positions; no reader is left for them.
		await db.query('DELETE FROM km_kept_days WHERE server_id = $1 AND device_id = $2', [
			serverId,
			deviceId
		]);

		// The bounded rows: one statement each. km_share_tokens keys on device_id
		// alone; only rows pinned to THIS server are removed — a legacy NULL-server
		// row is ambiguous across servers and left alone (it 404s on its own once no
		// connection carries the device).
		const bounded: [keyof DeleteDeviceCounts, string][] = [
			['km_device_access', 'DELETE FROM km_device_access WHERE server_id = $1 AND device_id = $2'],
			['km_share_tokens', 'DELETE FROM km_share_tokens WHERE server_id = $1 AND device_id = $2']
		];
		for (const [key, sql] of bounded) {
			const r = await db.query(sql, [serverId, deviceId]);
			deleted[key] = r.rowCount ?? 0;
		}

		// The registry row, then the marker (purged_at stays NULL: the loader's
		// purge is pending): the sync skips this pair from here on.
		const gone = await db.query('DELETE FROM km_devices WHERE server_id = $1 AND device_id = $2', [
			serverId,
			deviceId
		]);
		deleted.km_devices = gone.rowCount ?? 0;
		await db.query(
			`INSERT INTO km_deleted_devices (server_id, device_id, unique_id, deleted_by)
			 VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
			[serverId, deviceId, uniqueId, actor.id]
		);
		if (source !== 'traccar') {
			// the id must never come back: lift the allocation sequence to at least this id
			await db.query(
				`SELECT setval('km_osmand_device_seq', GREATEST($1::bigint, (SELECT last_value FROM km_osmand_device_seq)))`,
				[deviceId]
			);
		}
		return { name, source, deleted, purge: 'pending' };
	});
	publishShareChange();
	publishListChange();
	return done;
}

/** A deleted-device marker row (why the sync skips this pair, and who deleted it). */
export interface DeletedDeviceMarker {
	serverId: string;
	deviceId: number;
	uniqueId: string | null;
	deletedAt: string;
	deletedBy: string | null;
	/** null while the loader still owes the device's km_positions / km_pruned purge. */
	purgedAt: string | null;
}

/** All deleted-device markers, for the admin's undo list. */
export async function listDeletedMarkers(): Promise<DeletedDeviceMarker[]> {
	const r = await kmQuery<{
		server_id: string;
		device_id: string;
		unique_id: string | null;
		deleted_at: Date;
		deleted_by_username: string | null;
		purged_at: Date | null;
	}>(
		`SELECT m.server_id, m.device_id, m.unique_id, m.deleted_at, m.purged_at,
		        u.username AS deleted_by_username
		 FROM km_deleted_devices m
		 LEFT JOIN km_users u ON u.id = m.deleted_by
		 ORDER BY m.server_id, m.device_id`
	);
	return r.rows.map((row) => ({
		serverId: row.server_id,
		deviceId: parseInt(row.device_id),
		uniqueId: row.unique_id,
		deletedAt: row.deleted_at.toISOString(),
		deletedBy: row.deleted_by_username,
		purgedAt: row.purged_at ? row.purged_at.toISOString() : null
	}));
}

/**
 * What lifting a marker answered: 'lifted', 'purging' (the marker exists but the
 * loader's purge of the device's rows has not finished) or 'absent' (no marker).
 */
export type LiftMarkerResult = 'lifted' | 'purging' | 'absent';

/**
 * Lift a marker so the next sync re-imports the device. Only a marker whose purge
 * finished (purged_at stamped) may be lifted: lifting mid-purge would re-import the
 * device while the old rows are still going, so 'purging' answers without deleting.
 */
export async function removeDeletedMarker(
	serverId: string,
	deviceId: number
): Promise<LiftMarkerResult> {
	const r = await kmQuery(
		'DELETE FROM km_deleted_devices WHERE server_id = $1 AND device_id = $2 AND purged_at IS NOT NULL',
		[serverId, deviceId]
	);
	if ((r.rowCount ?? 0) > 0) return 'lifted';
	const m = await kmQuery(
		'SELECT 1 FROM km_deleted_devices WHERE server_id = $1 AND device_id = $2',
		[serverId, deviceId]
	);
	return (m.rowCount ?? 0) > 0 ? 'purging' : 'absent';
}
