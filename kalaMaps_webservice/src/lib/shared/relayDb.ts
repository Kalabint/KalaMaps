// DB access for the raw-node WebSocket relay (src/server.ts). That relay is
// compiled by a bare single-file `tsc src/server.ts` (see package.json "build"),
// so — exactly like ./cookies.ts — this module MUST stay dependency-free of
// $lib / $env / SvelteKit: it talks to Postgres directly through `pg` and
// process.env, mirroring the connection params the app pool uses (dbConfig).
//
// It provides precisely what the relay needs on a /ws/traccar upgrade:
//   - sessionUser(token)     identity from the session cookie (DB-validated)
//   - resolveTraccarRelay()  the enabled Traccar data source: ws URL + service token
//   - resolveShareRelay()    the upstream of a share link (its own connection, or the sole one)
//   - allowedDeviceIds(...)  the km-side device authz set used to filter the feed
//   - latestStoredPositions() newest stored fix of every device (initial live state)
//   - fetchPushedWindow()    push devices' fixes in a bounded window (/api/live-bridge)

import { createHash } from 'node:crypto';
import pg from 'pg';
import type { PushLatestRow } from './pushRelay.js';
import { parseShows, SHARE_ALIVE_SQL, type ShareShows } from './shareRules.js';

let _pool: pg.Pool | null = null;

function pool(): pg.Pool {
	if (!_pool) {
		// Same host/port/user/password/db keys the app's dbConfig reads. The DB is
		// bootstrapped by the SvelteKit side (same process) before any login, so the
		// relay connects straight to KM_DB.
		_pool = new pg.Pool({
			host: process.env.POSTGRES_HOST,
			port: parseInt(process.env.POSTGRES_PORT || '5445', 10),
			user: process.env.POSTGRES_USER,
			password: process.env.POSTGRES_PASSWORD,
			database: process.env.KM_DB || 'kalamaps_db',
			max: 4,
			idleTimeoutMillis: 30000
		});
		_pool.on('error', (err: Error) => console.error('WSS relay DB pool error:', err.message));
	}
	return _pool;
}

export interface RelayUser {
	id: number;
	isAdmin: boolean;
	/** The OIDC issuer this account was provisioned by; null = local account. */
	oidcIssuer: string | null;
}

/**
 * The first of the tokens that holds a session here, and its user: same sha256 scheme
 * and validity predicate as the app's security/session.ts findSession (unknown/expired
 * token, disabled or expired user all count for nothing). Read-only.
 */
export async function sessionUser(
	tokens: string[]
): Promise<(RelayUser & { token: string }) | null> {
	const hashes = tokens.map((t) => createHash('sha256').update(t).digest('hex'));
	const r = await pool().query(
		`SELECT s.token_hash, u.id, u.is_admin, u.oidc_issuer
		   FROM km_sessions s
		   JOIN km_users u ON u.id = s.user_id
		  WHERE s.token_hash = ANY($1::text[]) AND s.expires_at > now()
		    AND s.created_at > now() - interval '7 days'
		    AND NOT u.disabled
		    AND (u.expires_at IS NULL OR u.expires_at > now())
		  ORDER BY array_position($1::text[], s.token_hash)
		  LIMIT 1`,
		[hashes]
	);
	if (r.rowCount === 0) return null;
	return {
		token: tokens[hashes.indexOf(r.rows[0].token_hash)],
		id: Number(r.rows[0].id),
		isAdmin: r.rows[0].is_admin === true,
		oidcIssuer: r.rows[0].oidc_issuer ?? null
	};
}

/**
 * The device a valid share token grants live access to, or null when the token is
 * unknown, expired or revoked. This is the relay-side mirror of
 * validateShareToken() in $lib/server/security/shareToken — which the single-file
 * `tsc src/server.ts` relay build cannot import (same reason sessionUser() above
 * re-implements security/session.ts). Same sha256 lookup; validity = not revoked
 * AND (eternal OR not past expiry); returns the deviceId the live feed is filtered
 * to, the connection the link belongs to (serverId; null on a link from before
 * links carried one, see resolveShareRelay) PLUS the token's view_from/view_to so
 * the relay can clamp the feed to the window:
 * a fixed-window token still gets live frames, but only those with
 * view_from <= fixTime <= view_to (null view_to = live / unbounded upper end). The
 * view_from floor drops Traccar's pre-window last-known position (pushed on subscribe).
 */
export async function shareTokenDevice(token: string): Promise<{
	deviceId: number;
	serverId: string | null;
	viewFrom: Date;
	viewTo: Date | null;
	/** scrypt hash of the link's secret; null = the link is not protected. */
	secretHash: string | null;
	shows: ShareShows;
	/** When the link itself runs out, by its own end or its maker's account; null = no date. */
	endsAt: Date | null;
} | null> {
	const tokenHash = createHash('sha256').update(token).digest('hex');
	const r = await pool().query(
		`SELECT t.device_id, t.server_id, t.view_from, t.view_to, t.secret_hash, t.shows,
		        LEAST(t.expires_at,
		              (SELECT u.expires_at FROM km_users u WHERE u.id = t.created_by)) AS ends_at
		   FROM km_share_tokens t
		  WHERE t.token_hash = $1 AND ${SHARE_ALIVE_SQL}`,
		[tokenHash]
	);
	if (r.rowCount === 0) return null;
	return {
		deviceId: Number(r.rows[0].device_id),
		serverId: r.rows[0].server_id ?? null,
		viewFrom: r.rows[0].view_from,
		viewTo: r.rows[0].view_to ?? null,
		secretHash: r.rows[0].secret_hash ?? null,
		shows: parseShows(r.rows[0].shows),
		endsAt: r.rows[0].ends_at ?? null
	};
}

export interface RelayTarget {
	serverId: string;
	wsUrl: string;
	/** Traccar REST base WITH /api (loader convention) — same host the ws URL uses. */
	restApiBase: string;
	serviceToken: string;
}

/**
 * The Traccar data source whose live feed the relay forwards, bound to the
 * viewer's login provenance: the km_connections row whose oidc_issuer matches
 * the IdP the user was provisioned by. Local accounts have no remote IdP and
 * therefore no live upstream (idle socket) — same for an issuer whose row is
 * disabled or missing data-source creds. The live WS plane is single-upstream;
 * the multi-server key only spans the DB archive, not the realtime socket (the
 * client store keys devices by their Traccar-native id, which collides across
 * servers).
 *
 * ws URL: api_url is stored WITH the /api suffix (the loader appends /positions),
 * so strip a trailing /api and derive <base>/api/socket, http->ws. internal_base
 * (container-to-container, when set) is preferred over api_url.
 */
export async function resolveTraccarRelay(oidcIssuer: string): Promise<RelayTarget | null> {
	const r = await pool().query(
		`SELECT server_id, api_url, internal_base, service_token
		   FROM km_connections
		  WHERE oidc_issuer = $1
		    AND enabled AND service_token IS NOT NULL AND service_token <> ''
		    AND COALESCE(internal_base, api_url) IS NOT NULL
		  ORDER BY server_id
		  LIMIT 1`,
		[oidcIssuer]
	);
	if (r.rowCount === 0) return null;
	return toRelayTarget(r.rows[0]);
}

/**
 * Fallback for sessions WITHOUT login provenance (local accounts) or whose
 * issuer matches no connection row: if there is exactly ONE enabled connection
 * with a service token, that is the unambiguous live upstream. With several,
 * refuse — never guess which server's stream a viewer meant (the old
 * lowest-server_id-wins was rejected for exactly that).
 */
export async function resolveSoleTraccarRelay(): Promise<RelayTarget | null> {
	const r = await pool().query(
		`SELECT server_id, api_url, internal_base, service_token
		   FROM km_connections
		  WHERE enabled AND service_token IS NOT NULL AND service_token <> ''
		    AND COALESCE(internal_base, api_url) IS NOT NULL
		  LIMIT 2`
	);
	if (r.rowCount !== 1) return null;
	return toRelayTarget(r.rows[0]);
}

/**
 * One named connection as a live upstream: the same conditions as the resolvers
 * above (enabled, a service token, a base URL). null when the row is gone,
 * disabled or lacks either.
 */
export async function resolveServerRelay(serverId: string): Promise<RelayTarget | null> {
	const r = await pool().query(
		`SELECT server_id, api_url, internal_base, service_token
		   FROM km_connections
		  WHERE server_id = $1
		    AND enabled AND service_token IS NOT NULL AND service_token <> ''
		    AND COALESCE(internal_base, api_url) IS NOT NULL`,
		[serverId]
	);
	if (r.rowCount === 0) return null;
	return toRelayTarget(r.rows[0]);
}

/**
 * The upstream a share link is served from. A link names its connection
 * (km_share_tokens.server_id): that one, or nothing when it is gone or disabled.
 * A link from before links carried a server falls back to the sole enabled
 * connection, which is what every link resolved to until then.
 */
export async function resolveShareRelay(serverId: string | null): Promise<RelayTarget | null> {
	return serverId ? resolveServerRelay(serverId) : resolveSoleTraccarRelay();
}

/** The server_ids of every connection that could serve as a live upstream, ordered. */
export async function enabledRelayServerIds(): Promise<string[]> {
	const r = await pool().query(
		`SELECT server_id
		   FROM km_connections
		  WHERE enabled AND service_token IS NOT NULL AND service_token <> ''
		    AND COALESCE(internal_base, api_url) IS NOT NULL
		  ORDER BY server_id`
	);
	return r.rows.map((row: { server_id: string }) => row.server_id);
}

function toRelayTarget(row: {
	server_id: string;
	api_url: string | null;
	internal_base: string | null;
	service_token: string;
}): RelayTarget | null {
	const base = String(row.internal_base || row.api_url)
		.replace(/\/+$/, '')
		.replace(/\/api$/, '');
	if (!/^https?:\/\//i.test(base)) return null;
	const wsUrl = base.replace(/^http/, 'ws') + '/api/socket';
	return {
		serverId: row.server_id,
		wsUrl,
		restApiBase: base + '/api',
		serviceToken: row.service_token
	};
}

/**
 * The Traccar-native device ids the user may see on `serverId`. Returns null for
 * "all" (admins are unfiltered, matching a Traccar admin's own token). Non-admins
 * get the allow-set MINUS the block-set (deny-overrides, same as km_device_access).
 */
export async function allowedDeviceIds(
	serverId: string,
	userId: number,
	isAdmin: boolean
): Promise<Set<number> | null> {
	if (isAdmin) return null;
	const r = await pool().query(
		`SELECT device_id, kind FROM km_device_access WHERE server_id = $1 AND user_id = $2`,
		[serverId, userId]
	);
	const allow = new Set<number>();
	const block = new Set<number>();
	for (const row of r.rows) {
		(row.kind === 'block' ? block : allow).add(Number(row.device_id));
	}
	for (const b of block) allow.delete(b);
	return allow;
}

/**
 * An enabled push device, as a predicate on km_devices d: source <> 'traccar' on a
 * server_id without an enabled data source (the loader's push_units rule).
 */
const PUSH_DEVICE_SQL = `NOT d.disabled AND d.source <> 'traccar'
	AND NOT EXISTS (SELECT 1 FROM km_connections c
	                 WHERE c.server_id = d.server_id AND c.enabled
	                   AND c.api_url IS NOT NULL AND c.service_token IS NOT NULL)`;

/** A naive-UTC timestamp column as ISO 8601 with Z. */
const isoSql = (c: string) => `to_char(${c}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** A fix stamped further ahead than the device's clock may run is no place it has been. */
const notFutureSql = (c: string) => `${c} <= (now() AT TIME ZONE 'UTC') + interval '5 minutes'`;

/**
 * The newest clean stored fix of every device, or with `only` of that one: from
 * km_positions, and for a device whose rows have rolled out of it from km_pruned
 * (the rule of $lib/server/storage/lastFix). One index probe per device and table;
 * no Traccar call. Spike-flagged rows and (0,0) are skipped; pending (NULL) ones
 * count, a fresh fix is not yet despiked. Rows come back in Traccar's position
 * shape. A deleted device has no km_devices row.
 */
export async function latestStoredPositions(only?: {
	serverId: string;
	deviceId: number;
}): Promise<PushLatestRow[]> {
	const r = await pool().query(
		`SELECT d.server_id, d.device_id, d.name, d.source, (${PUSH_DEVICE_SQL}) AS push,
		        p.id, ${isoSql('p.fixtime')} AS fix_time,
		        ${isoSql("p.ingested_at AT TIME ZONE 'UTC'")} AS server_time,
		        p.lat, p.lon, p.speed, p.course, p.altitude, p.accuracy, p.attributes
		   FROM km_devices d
		   LEFT JOIN LATERAL (
		        (SELECT q.id, q.fixtime, q.ingested_at, q.lat, q.lon,
		                q.speed, q.course, q.altitude, q.accuracy, q.attributes
		           FROM km_positions q
		          WHERE q.server_id = d.server_id AND q.deviceid = d.device_id
		            AND q.is_spike IS NOT TRUE AND NOT (q.lat = 0 AND q.lon = 0)
		            AND ${notFutureSql('q.fixtime')}
		          ORDER BY q.fixtime DESC LIMIT 1)
		        UNION ALL
		        (SELECT a.id, a.fixtime, NULL, ST_Y(a.geom), ST_X(a.geom),
		                a.speed, a.course, a.altitude, a.accuracy, a.attributes
		           FROM km_pruned a
		          WHERE a.server_id = d.server_id AND a.deviceid = d.device_id
		            AND NOT (ST_X(a.geom) = 0 AND ST_Y(a.geom) = 0)
		            AND ${notFutureSql('a.fixtime')}
		          ORDER BY a.fixtime DESC LIMIT 1)
		        LIMIT 1) p ON true
		  ${only ? 'WHERE d.server_id = $1 AND d.device_id = $2' : ''}
		  ORDER BY d.server_id, d.device_id`,
		only ? [only.serverId, only.deviceId] : []
	);
	return r.rows.map((row): PushLatestRow => {
		const serverId = String(row.server_id);
		const deviceId = Number(row.device_id);
		let position: PushLatestRow['position'] = null;
		if (row.id !== null && row.id !== undefined) {
			let attributes: Record<string, unknown> = {};
			try {
				const a: unknown = row.attributes ? JSON.parse(row.attributes) : {};
				if (a !== null && typeof a === 'object' && !Array.isArray(a))
					attributes = a as Record<string, unknown>;
			} catch {
				/* unreadable attributes: none */
			}
			const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
			position = {
				id: Number(row.id),
				deviceId,
				fixTime: row.fix_time,
				deviceTime: row.fix_time,
				...(row.server_time ? { serverTime: row.server_time } : {}),
				latitude: Number(row.lat),
				longitude: Number(row.lon),
				speed: num(row.speed),
				course: num(row.course),
				altitude: num(row.altitude),
				accuracy: num(row.accuracy),
				attributes,
				valid: true,
				// Read from the archive: nothing that is coming in.
				...(row.push === false || row.source === 'import' ? { stored: true } : {})
			};
		}
		return {
			serverId,
			deviceId,
			name: String(row.name),
			...(row.source === 'import' ? { imported: true } : {}),
			...(row.push === false ? { positionOnly: true } : {}),
			position
		};
	});
}

/** One push device's fix in a window; speed in KNOTS, as stored. */
export interface PushedWindowPosition {
	serverId: string;
	deviceId: number;
	latitude: number;
	longitude: number;
	fixTime: string;
	speed: number;
	altitude?: number;
}

/**
 * The push devices' clean fixes in [from, to], from km_positions: the webservice
 * writes it on receipt, so it is their source. Only devices the viewer may see
 * (allowedDeviceIds per server_id, as the push relay) with last_fixtime inside
 * the window; `only` narrows to that device. At most one fix per second and
 * device, its newest: a fast device sends 10/s. Unordered across devices.
 */
export async function fetchPushedWindow(
	from: Date,
	to: Date,
	viewer: { id: number; isAdmin: boolean },
	only?: { serverId: string; deviceId: number }
): Promise<PushedWindowPosition[]> {
	const found = await pool().query(
		`SELECT d.server_id, d.device_id
		   FROM km_devices d
		  WHERE ${PUSH_DEVICE_SQL} AND d.last_fixtime >= $1
		  ${only ? 'AND d.server_id = $2 AND d.device_id = $3' : ''}`,
		only ? [from, only.serverId, only.deviceId] : [from]
	);
	const allowed = new Map<string, Set<number> | null>();
	const servers: string[] = [];
	const ids: number[] = [];
	for (const row of found.rows) {
		const serverId = String(row.server_id);
		const deviceId = Number(row.device_id);
		if (!allowed.has(serverId))
			allowed.set(serverId, await allowedDeviceIds(serverId, viewer.id, viewer.isAdmin));
		const set = allowed.get(serverId) as Set<number> | null;
		if (set !== null && !set.has(deviceId)) continue;
		servers.push(serverId);
		ids.push(deviceId);
	}
	if (!ids.length) return [];
	// One (server_id, deviceid, fixtime) index range per device. fixtime is naive
	// UTC: the bounds go as ISO strings, a Date would be sent in local time.
	const r = await pool().query(
		`SELECT d.server_id, d.device_id, ${isoSql('p.fixtime')} AS fix_time,
		        p.lat, p.lon, p.speed, p.altitude
		   FROM unnest($1::text[], $2::bigint[]) AS d(server_id, device_id)
		  CROSS JOIN LATERAL (
		        SELECT DISTINCT ON (date_trunc('second', q.fixtime))
		               q.fixtime, q.lat, q.lon, q.speed, q.altitude
		          FROM km_positions q
		         WHERE q.server_id = d.server_id AND q.deviceid = d.device_id
		           AND q.fixtime >= $3 AND q.fixtime <= $4
		           AND q.is_spike IS NOT TRUE
		         ORDER BY date_trunc('second', q.fixtime), q.fixtime DESC) p`,
		[servers, ids, from.toISOString(), to.toISOString()]
	);
	return r.rows.map(
		(row): PushedWindowPosition => ({
			serverId: String(row.server_id),
			deviceId: Number(row.device_id),
			latitude: Number(row.lat),
			longitude: Number(row.lon),
			fixTime: row.fix_time,
			speed: Number(row.speed ?? 0),
			altitude: row.altitude === null ? undefined : Number(row.altitude)
		})
	);
}

// Bounded fan-out batch size: per-device REST reads run in groups of this many,
// never one burst per fleet.
const FETCH_BATCH = 8;

/**
 * A raw Traccar /positions row, narrowed to the fields the live-edge callers
 * project from. Traccar sends far more per row (a big `attributes` blob ~5x this
 * size); the callers keep only these. `speed` is in KNOTS (Traccar's unit) —
 * callers convert (*1.852 → km/h).
 */
export interface TraccarPosition {
	deviceId: number;
	latitude: number;
	longitude: number;
	fixTime: string;
	speed?: number;
	course?: number;
	altitude?: number;
}

/**
 * Bounded-window position fetch — the ONE server-side Traccar read shared by the
 * map's live-trail seed (/api/live-bridge) and the public /tripshare live edge
 * (Leg C). It exists here, beside the relay resolvers, so the service token read
 * off the resolved RelayTarget is sent as the Bearer and NEVER leaves the server.
 *
 * Fans the per-device reads out in batches of FETCH_BATCH so a large fleet never
 * hits Traccar as one burst, and returns the raw rows flat (each caller projects
 * to its own shape). Per-device failures degrade to an empty result for that
 * device (logged) rather than failing the whole fetch.
 *
 * HARD RULE: the window is bounded ONLY by from/to — there is NEVER a `limit`
 * param. Traccar up to 6.16 ignores `limit`; from 6.18 it is honoured, but only
 * together with deviceId+from+to, so it never stands in for the window. An
 * UNBOUNDED range (no from/to) once OOM-killed the Traccar JVM. from/to is the
 * only safe bound, so callers MUST pass a real, bounded window.
 */
/** Device id -> category from Traccar's /devices; empty on any failure. */
export async function fetchTraccarCategories(relay: RelayTarget): Promise<Record<number, string>> {
	try {
		const res = await fetch(`${relay.restApiBase}/devices`, {
			headers: { Authorization: `Bearer ${relay.serviceToken}`, Accept: 'application/json' }
		});
		if (!res.ok) return {};
		const body = await res.json();
		const out: Record<number, string> = {};
		if (Array.isArray(body))
			for (const d of body as { id: number; category?: string | null }[])
				if (d.category) out[d.id] = d.category;
		return out;
	} catch (err) {
		console.warn(
			'fetchTraccarCategories failed:',
			err instanceof Error ? err.message : String(err)
		);
		return {};
	}
}

export async function fetchTraccarWindow(
	relay: RelayTarget,
	deviceIds: number[],
	from: Date,
	to: Date
): Promise<TraccarPosition[]> {
	const fromIso = from.toISOString();
	const toIso = to.toISOString();

	const fetchDevice = async (id: number): Promise<TraccarPosition[]> => {
		try {
			// NEVER a `limit` param — from/to is the only bound (an unbounded range
			// once OOM-killed the Traccar JVM).
			const url =
				`${relay.restApiBase}/positions?deviceId=${id}` +
				`&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`;
			const res = await fetch(url, {
				headers: { Authorization: `Bearer ${relay.serviceToken}`, Accept: 'application/json' }
			});
			if (!res.ok) return [];
			const body = await res.json();
			return Array.isArray(body) ? (body as TraccarPosition[]) : [];
		} catch (err) {
			// dependency-free module (single-file relay build): console, not $lib/logger.
			console.warn(
				`fetchTraccarWindow: device ${id} fetch failed:`,
				err instanceof Error ? err.message : String(err)
			);
			return [];
		}
	};

	// Bounded fan-out: batches of FETCH_BATCH, never the whole fleet at once.
	const out: TraccarPosition[] = [];
	for (let i = 0; i < deviceIds.length; i += FETCH_BATCH) {
		const batch = await Promise.all(deviceIds.slice(i, i + FETCH_BATCH).map(fetchDevice));
		for (const rows of batch) out.push(...rows);
	}
	return out;
}
