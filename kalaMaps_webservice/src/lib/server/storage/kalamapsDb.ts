import pg from 'pg';
import { env } from '$env/dynamic/private';
import { dbConfig } from '$lib/server/config';
import { logger } from '$lib/logger';
import { hashPassword } from '$lib/server/security/password';
import { migrationsSql } from '$lib/server/storage/migrations';
import { fetchTraccarWindow, type RelayTarget, type TraccarPosition } from '$lib/shared/relayDb';
import { addWayPoints } from '$lib/server/storage/wayPoints';
import { circleParams, inCirclesSql, type Circle } from '$lib/shared/shareRules';

/**
 * kalamaps_db — the KalaMaps-owned database, mixed contents
 * (users/sessions here; pruned-position archive and h3 stats join
 * it as those legs land). The database itself is never dropped — only
 * individually regenerable tables (e.g. h3 stats) may be rebuilt.
 * Bootstrapped here on first use.
 */
const APP_DB_NAME = env.KM_DB || 'kalamaps_db';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS km_users (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	username text NOT NULL UNIQUE,
	name text NOT NULL DEFAULT '',
	email text NOT NULL DEFAULT '',
	password_hash text,
	is_admin boolean NOT NULL DEFAULT false,
	disabled boolean NOT NULL DEFAULT false,
	-- NULL = never expires; checked at login and on every session validation
	expires_at timestamptz,
	-- Traccar's User.readonly: a non-admin may not change the own password
	-- (security/ownPassword.ts); set from the Users page ("Password change")
	readonly boolean NOT NULL DEFAULT false,
	-- prepared: non-interactive worker accounts (pruner/fuposta API access);
	-- excluded from login and from the admin user list
	service boolean NOT NULL DEFAULT false,
	oidc_issuer text,
	oidc_sub text,
	-- per-user UI preferences (Traccar keeps the equivalent in user attributes);
	-- shape + defaults live in $lib/userPrefs, never in SQL
	prefs jsonb NOT NULL DEFAULT '{}'::jsonb,
	created_at timestamptz NOT NULL DEFAULT now(),
	UNIQUE (oidc_issuer, oidc_sub)
);

-- Append-only audit of auth and admin actions (actor_username denormalized so
-- rows survive user deletion)
CREATE TABLE IF NOT EXISTS km_audit (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	at timestamptz NOT NULL DEFAULT now(),
	actor_id bigint REFERENCES km_users(id) ON DELETE SET NULL,
	actor_username text NOT NULL,
	action text NOT NULL,
	target text NOT NULL DEFAULT '',
	detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS km_audit_at_idx ON km_audit (at);

CREATE TABLE IF NOT EXISTS km_sessions (
	token_hash text PRIMARY KEY,
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	created_at timestamptz NOT NULL DEFAULT now(),
	expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS km_sessions_expires_idx ON km_sessions (expires_at);

-- Access keys for programs (security/apiKeys.ts): read only, acting as their owner.
-- Only the sha256 of the key is stored; hint is its last 4 characters, to tell keys
-- apart. expires_at NULL = never expires. Deleting a key deletes the row.
CREATE TABLE IF NOT EXISTS km_api_keys (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	name text NOT NULL,
	token_hash text NOT NULL UNIQUE,
	hint text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	expires_at timestamptz,
	last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS km_api_keys_user_idx ON km_api_keys (user_id);

-- Read-only share tokens: a scoped grant to view ONE device's track, clamped to
-- a fixed viewable window. Same sha256-hash-at-rest scheme as km_sessions (raw
-- token never stored). The window (view_from..view_to) is the authority for what
-- the token-gated /w route may show — enforced from this row, never from the URL.
-- view_to NULL = up to "now" (live). expires_at bounds the token's own lifetime,
-- independent of the viewable window; NULL = never expires (eternal, the default).
-- revoked_at is a soft-delete: NULL = active, a value = revoked (the row STAYS so
-- a revoked link can be reactivated).
CREATE TABLE IF NOT EXISTS km_share_tokens (
	token_hash text PRIMARY KEY,
	-- raw token kept ALONGSIDE its hash so the admin panel can render the
	-- copyable /tripshare/<token> link (an intentional tradeoff; token_hash
	-- stays the lookup key). Legacy rows default to '' (no link to show).
	token text NOT NULL DEFAULT '',
	device_id bigint NOT NULL,
	view_from timestamptz NOT NULL,
	view_to timestamptz,
	-- NULL = never expires (eternal); a value bounds the token's own lifetime
	expires_at timestamptz,
	-- soft-delete: NULL = active, a value = revoked (row kept for reactivation)
	revoked_at timestamptz,
	-- per-visit stats for the admin panel; bumped once per /w page open (not per poll)
	visit_count integer NOT NULL DEFAULT 0,
	last_visit_at timestamptz,
	created_at timestamptz NOT NULL DEFAULT now(),
	-- a share link belongs to one connection: device_id repeats across servers.
	-- NULL = a link from before this column; it is served by the sole enabled
	-- connection (resolveShareRelay)
	server_id text,
	-- optional per-link secret (scrypt hash); NULL = the link is open to anyone holding it
	secret_hash text,
	-- whose place names the link shows; NULL = none
	places_user_id bigint REFERENCES km_users(id) ON DELETE SET NULL,
	-- who made the link; it works only while that account holds the device.
	-- NULL = no account (a phone's Traccar token, or a link from before)
	created_by bigint REFERENCES km_users(id) ON DELETE CASCADE,
	-- the maker's switches (shared/shareRules.ts parseShows); NULL = none were made
	shows jsonb
);
CREATE INDEX IF NOT EXISTS km_share_tokens_expires_idx ON km_share_tokens (expires_at);

-- Places a user has named (storage/places.ts). Each is its namer's alone.
CREATE TABLE IF NOT EXISTS km_places (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
	icon text NOT NULL DEFAULT 'place',
	lat double precision NOT NULL,
	lon double precision NOT NULL,
	radius_m integer NOT NULL DEFAULT 300 CHECK (radius_m BETWEEN 50 AND 1000),
	created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS km_places_user_idx ON km_places (user_id);

-- Device registry, keyed (server_id, device_id). server_id is the km_connections
-- slug — the multi-server key.
CREATE TABLE IF NOT EXISTS km_devices (
	server_id text NOT NULL DEFAULT 'traccar',
	device_id bigint NOT NULL,
	name text NOT NULL,
	-- Traccar's uniqueId (IMEI etc.) — the physical-tracker fingerprint; the
	-- duplicate-server detector matches on it across connections
	unique_id text,
	disabled boolean NOT NULL DEFAULT false,
	source text NOT NULL DEFAULT 'traccar',
	-- h3 ingestion is opt-in per device; the pruner is always on
	h3_enabled boolean NOT NULL DEFAULT false,
	-- coverage window (now-anchored): NULL = full history (now-all);
	-- a value = rolling [now - coverage_window, now]
	coverage_window interval,
	-- newest fix known upstream (Traccar lastUpdate) — the loader's catch-up
	-- target, kept fresh by the device-freshness poller, NOT the loader
	last_fixtime timestamptz,
	-- the loader catches up oldest-first; a priority device jumps that queue
	priority boolean NOT NULL DEFAULT false,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (server_id, device_id)
);

-- Deleted-device markers: the admin Delete removes the km_devices row and leaves this
-- marker so the device does not come back while the source still has it. The big
-- tables are NOT deleted in that request: the loader's reconcile_deleted walks each
-- marker whose purged_at IS NULL, purges the device's km_positions / km_pruned rows in
-- capped batches per tick, and stamps purged_at (dropping the loader/pruner cursors)
-- once both are empty. The Traccar sync (upsertDevices) skips marked (server_id,
-- device_id) pairs; the OsmAnd auto-registration skips markers whose unique_id the
-- phone sends (an id is never reused). Traccar itself is never written to. An admin
-- lifts a marker (DELETE /api/devices/deleted/[serverId]/[deviceId]) once purged_at is
-- stamped; the next sync then re-imports the device as a new, disabled one.
CREATE TABLE IF NOT EXISTS km_deleted_devices (
	server_id text NOT NULL,
	device_id bigint NOT NULL,
	-- the device's unique_id at deletion: the OsmAnd auto-registration matches
	-- markers by identifier, the device_id alone would not (a new phone gets a new id)
	unique_id text,
	deleted_at timestamptz NOT NULL DEFAULT now(),
	deleted_by bigint REFERENCES km_users(id) ON DELETE SET NULL,
	-- NULL = the loader's purge of the device's km_positions / km_pruned rows is
	-- pending; stamped when it finishes (undo only after the stamp)
	purged_at timestamptz,
	PRIMARY KEY (server_id, device_id)
);
-- Monotonic device_id source for OsmAnd phones: a dismissed id is never handed to another
-- phone (allocation is GREATEST(max+1, nextval), under the register lock).
CREATE SEQUENCE IF NOT EXISTS km_osmand_device_seq;

-- Per-user device authz. kind = allow | block; effective access = allow MINUS
-- block (deny-overrides). Traccar grants land as allow rows (synced per login /
-- on schedule); blocks are KalaMaps-owned and never clobbered by a sync.
CREATE TABLE IF NOT EXISTS km_device_access (
	server_id text NOT NULL DEFAULT 'traccar',
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	device_id bigint NOT NULL,
	kind text NOT NULL DEFAULT 'allow' CHECK (kind IN ('allow', 'block')),
	PRIMARY KEY (server_id, user_id, device_id, kind),
	FOREIGN KEY (server_id, device_id) REFERENCES km_devices (server_id, device_id) ON DELETE CASCADE
);

-- Runtime-tunable settings (overrides only; defaults live in consumer code)
CREATE TABLE IF NOT EXISTS km_settings (
	key text PRIMARY KEY,
	value jsonb NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now(),
	updated_by bigint REFERENCES km_users(id) ON DELETE SET NULL
);

-- External systems KalaMaps connects to: a Traccar data source and/or an OIDC
-- IdP, roles by NULLable column (Traccar fills both halves; an Authentik-style
-- IdP only the OIDC half). The server-manager UI owns it; the loader reads
-- data-source rows for creds, the auth layer reads IdP rows for OIDC config.
-- server_id is a stable text slug and IS the multi-server key carried into
-- km_positions / km_devices / km_device_access / km_pruned. Secrets are
-- plaintext for now (AES-256-GCM is the planned upgrade); never returned by the
-- read API (write-only).
CREATE TABLE IF NOT EXISTS km_connections (
	server_id text PRIMARY KEY,
	name text NOT NULL DEFAULT '',
	-- data-source role (Traccar REST) — NULL if the row is not a data source
	api_url text,
	internal_base text,
	service_token text,
	-- IdP role (OIDC) — NULL if the row is not an IdP
	oidc_issuer text,
	oidc_client_id text,
	oidc_client_secret text,
	oidc_redirect_uri text,
	oidc_enabled boolean NOT NULL DEFAULT false,
	-- gates the loader fetch for the data-source role
	enabled boolean NOT NULL DEFAULT false,
	-- set by the loader when Traccar rejects the service token (401); NULL = ok
	last_auth_error timestamptz,
	created_at timestamptz NOT NULL DEFAULT now()
);

-- Track files to import, one row each, kept after the import: what takes it out and puts it
-- in again, and what the list downloads. The webservice stores the file; the loader parses it
-- and writes km_positions (loader/track_import.py, which owns the status values and
-- content). Lists never read the file column.
CREATE TABLE IF NOT EXISTS km_file_import (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	server_id text NOT NULL,
	deviceid bigint NOT NULL,
	name text NOT NULL,
	-- 'gpx', 'csv' or 'json' by its first bytes
	kind text,
	-- of the file as chosen, not of the gzip; NULL while the pieces arrive
	sha256 text,
	size bigint NOT NULL DEFAULT 0,
	stored_size bigint NOT NULL DEFAULT 0,
	file bytea NOT NULL DEFAULT '',
	-- tracks, points, span, distance, bounds, new / there / left out and why, seams
	content jsonb NOT NULL DEFAULT '{}',
	status text NOT NULL DEFAULT 'uploading',
	-- fixes worked through in the running step
	progress bigint NOT NULL DEFAULT 0,
	attempts integer NOT NULL DEFAULT 0,
	error text,
	-- the span of the file's rows in km_positions, once a load began
	first_fix timestamp,
	last_fix timestamp,
	uploaded_by bigint REFERENCES km_users(id) ON DELETE SET NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	started_at timestamptz,
	finished_at timestamptz,
	UNIQUE (server_id, deviceid, sha256),
	-- deleting a device drops its files with it
	FOREIGN KEY (server_id, deviceid) REFERENCES km_devices(server_id, device_id) ON DELETE CASCADE
);

-- An upload in progress: the gzipped file in pieces, under the request size limit.
CREATE TABLE IF NOT EXISTS km_file_import_pieces (
	file_id bigint NOT NULL REFERENCES km_file_import(id) ON DELETE CASCADE,
	at bigint NOT NULL,
	data bytea NOT NULL,
	PRIMARY KEY (file_id, at)
);

-- LOD pyramid (zoom -> tier + pruner D/T per tier). log2_m = log2(distance_m):
-- 15 = 32768 m coarsest .. 3 = 8 m finest, so HIGH is coarse.
CREATE TABLE IF NOT EXISTS km_tiers (
	log2_m int PRIMARY KEY,
	distance_m numeric NOT NULL,
	time_min numeric NOT NULL,
	min_zoom int NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now()
);

-- Control plane: job queue (workers claim with FOR UPDATE SKIP LOCKED)
CREATE TABLE IF NOT EXISTS km_jobs (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	kind text NOT NULL,
	params jsonb NOT NULL DEFAULT '{}',
	status text NOT NULL DEFAULT 'queued',
	requested_by bigint REFERENCES km_users(id) ON DELETE SET NULL,
	worker text,
	created_at timestamptz NOT NULL DEFAULT now(),
	started_at timestamptz,
	finished_at timestamptz,
	progress jsonb NOT NULL DEFAULT '{}',
	result jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS km_jobs_status_idx ON km_jobs (status, kind);

-- Worker liveness heartbeats
CREATE TABLE IF NOT EXISTS km_workers (
	name text PRIMARY KEY,
	last_seen timestamptz NOT NULL,
	version text NOT NULL DEFAULT '',
	detail jsonb NOT NULL DEFAULT '{}'
);

-- Messages (server/messages, docs/contracts). Targets are an administrator's, rules a
-- user's. A rule goes with its user, place, device and target.
CREATE TABLE IF NOT EXISTS km_msg_targets (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	name text NOT NULL UNIQUE,
	kind text NOT NULL CHECK (kind IN ('webhook', 'ntfy')),
	url text NOT NULL,
	token text,
	created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS km_msg_rules (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	server_id text NOT NULL,
	device_id bigint NOT NULL,
	kind text NOT NULL CHECK (kind IN ('arrives', 'leaves', 'silent', 'battery')),
	place_id bigint REFERENCES km_places(id) ON DELETE CASCADE,
	hours integer,
	percent integer,
	target_id bigint NOT NULL REFERENCES km_msg_targets(id) ON DELETE CASCADE,
	with_place boolean NOT NULL DEFAULT false,
	with_link boolean NOT NULL DEFAULT false,
	with_coords boolean NOT NULL DEFAULT false,
	-- the maker's time zone and the address they reach this server by, for the text
	tz text NOT NULL DEFAULT 'UTC',
	origin text,
	enabled boolean NOT NULL DEFAULT true,
	-- nothing that happened before this is sent; NULL while the rule may not run
	armed_at timestamptz DEFAULT now(),
	state jsonb,
	created_at timestamptz NOT NULL DEFAULT now(),
	FOREIGN KEY (server_id, device_id) REFERENCES km_devices (server_id, device_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS km_msg_rules_one_idx
	ON km_msg_rules (user_id, server_id, device_id, kind, COALESCE(place_id, 0));
CREATE INDEX IF NOT EXISTS km_msg_rules_device_idx ON km_msg_rules (server_id, device_id);
-- How far each device with rules has been read, and what was seen there
CREATE TABLE IF NOT EXISTS km_msg_devices (
	server_id text NOT NULL,
	device_id bigint NOT NULL,
	cursor_t timestamp without time zone NOT NULL,
	cursor_id bigint NOT NULL DEFAULT 0,
	state jsonb NOT NULL,
	-- the clock has looked at the silence after the newest fix
	quiet_done boolean NOT NULL DEFAULT false,
	-- the longest silence the device has by itself, and when that was worked out
	usual_s double precision,
	usual_at timestamptz,
	PRIMARY KEY (server_id, device_id),
	FOREIGN KEY (server_id, device_id) REFERENCES km_devices (server_id, device_id) ON DELETE CASCADE
);
-- One row per thing that happened to a rule: what makes a message be sent once
CREATE TABLE IF NOT EXISTS km_msg_events (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	rule_id bigint NOT NULL REFERENCES km_msg_rules(id) ON DELETE CASCADE,
	event_at timestamptz NOT NULL,
	lat double precision,
	lon double precision,
	drive_from timestamptz,
	drive_to timestamptz,
	status text NOT NULL DEFAULT 'pending'
		CHECK (status IN ('pending', 'sent', 'failed', 'late', 'cancelled')),
	attempts integer NOT NULL DEFAULT 0,
	next_try_at timestamptz NOT NULL DEFAULT now(),
	last_error text,
	sent_at timestamptz,
	created_at timestamptz NOT NULL DEFAULT now(),
	UNIQUE (rule_id, event_at)
);
CREATE INDEX IF NOT EXISTS km_msg_events_due_idx ON km_msg_events (next_try_at) WHERE status = 'pending';
`;

// Current 13-tier pyramid (the zoom->LOD source map; resolvePrunedTier reads it);
// the pruner will own this seed once it exists — until then the webservice seeds
// it so the settings UI has real rows to edit. Keyed by log2(distance_m), so
// log2_m 15 = 32768 m is the COARSEST and 3 = 8 m the finest. Adding a tier does
// not renumber the others — see docs/design/lod-tier-ladder.md.
const TIER_SEED: [number, number, number, number][] = [
	// [log2_m, distance_m, time_min, min_zoom]
	[15, 32768, 8192, 0],
	[14, 16384, 4096, 4],
	[13, 8192, 2048, 5],
	[12, 4096, 1024, 6],
	[11, 2048, 512, 7],
	[10, 1024, 512, 8],
	[9, 512, 256, 9],
	[8, 256, 128, 10],
	[7, 128, 64, 11],
	[6, 64, 64, 12],
	[5, 32, 64, 14],
	[4, 16, 64, 18],
	[3, 8, 64, 19]
];

async function seedTiers(pool: pg.Pool): Promise<void> {
	const r = await pool.query('SELECT count(*)::int AS n FROM km_tiers');
	if (r.rows[0].n > 0) return;
	for (const [log2m, d, t, z] of TIER_SEED) {
		await pool.query(
			'INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES ($1,$2,$3,$4)',
			[log2m, d, t, z]
		);
	}
	logger.info('kalamapsDb: seeded km_tiers with the 13-tier pyramid');
}

export { TIER_SEED };

function quoteIdent(name: string): string {
	return '"' + name.replace(/"/g, '""') + '"';
}

async function ensureDatabaseExists(): Promise<void> {
	// Connect to the always-present `postgres` maintenance DB to create kalamaps_db.
	const admin = new pg.Client({
		host: dbConfig.host,
		port: dbConfig.port,
		user: dbConfig.user,
		password: dbConfig.password,
		database: 'postgres'
	});
	await admin.connect();
	try {
		const r = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [APP_DB_NAME]);
		if (r.rowCount === 0) {
			logger.info(`kalamapsDb: creating database ${APP_DB_NAME}`);
			await admin.query(`CREATE DATABASE ${quoteIdent(APP_DB_NAME)}`);
		}
	} finally {
		await admin.end();
	}
}

async function seedAdmin(pool: pg.Pool): Promise<void> {
	const username = env.KM_ADMIN_USERNAME;
	const password = env.KM_ADMIN_PASSWORD;
	if (!username || !password) return;

	const r = await pool.query('SELECT count(*)::int AS n FROM km_users');
	if (r.rows[0].n > 0) return;

	const passwordHash = await hashPassword(password);
	await pool.query(
		`INSERT INTO km_users (username, name, password_hash, is_admin) VALUES ($1, $1, $2, true)`,
		[username, passwordHash]
	);
	logger.info(`kalamapsDb: seeded initial admin user "${username}"`);
}

async function bootstrap(): Promise<pg.Pool> {
	await ensureDatabaseExists();
	const pool = new pg.Pool({
		host: dbConfig.host,
		port: dbConfig.port,
		user: dbConfig.user,
		password: dbConfig.password,
		database: APP_DB_NAME,
		// Shared concurrency cap for ALL clients of this webservice against
		// kalamaps_db — the per-pool max IS the multi-client backstop (excess tile
		// requests queue, never overwhelm Postgres). Sized for ~5 browsers each
		// painting a viewport (~15 tiles): 30 slots ≈ 6 per browser vs 1 at the old
		// max=5. Bounded by the shared cluster budget (max_connections=100, ~3
		// reserved, Traccar JDBC holds ~20), not RAM (30 × 128 MB work_mem ≈ 3.8 GB)
		// and not directly core count — geometry-bound heavy tiles are CPU-bound
		// past roughly one per core; the headroom keeps light/empty tiles from
		// queuing behind them.
		max: 30,
		idleTimeoutMillis: dbConfig.idleTimeoutMillis,
		statement_timeout: dbConfig.statement_timeout
	});
	// Idle clients emit here when the DB goes away; without a handler that is a
	// fatal Unhandled 'error' event (crashed the whole webservice on DB restart).
	pool.on('error', (err) => logger.error('kalamapsDb pool error', { error: err.message }));
	// One query: the multi-statement simple protocol runs it as a single transaction
	await pool.query(migrationsSql('before-schema') + SCHEMA_SQL + migrationsSql('after-schema'));
	await seedAdmin(pool);
	await seedTiers(pool);
	logger.info(`kalamapsDb: ready (${APP_DB_NAME})`);
	return pool;
}

let bootstrapPromise: Promise<pg.Pool> | null = null;

function getAppPool(): Promise<pg.Pool> {
	if (!bootstrapPromise) {
		bootstrapPromise = bootstrap().catch((err) => {
			// Reset so the next request retries instead of caching the failure forever
			bootstrapPromise = null;
			throw err;
		});
	}
	return bootstrapPromise;
}

/**
 * Create this service's tables at server start, retrying until Postgres answers. The
 * workers read km_devices, km_jobs and km_settings; without this they would exist only
 * after the first request or device poll that reaches the database.
 */
export function ensureSchema(retryMs = 5_000): void {
	getAppPool().catch((err: Error) => {
		logger.warn('kalamapsDb: not ready, retrying', { message: err.message, retryMs });
		setTimeout(() => ensureSchema(retryMs), retryMs);
	});
}

export async function kmQuery<R extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params?: unknown[]
): Promise<pg.QueryResult<R>> {
	const pool = await getAppPool();
	return pool.query<R>(text, params);
}

/**
 * Runs fn on one pooled client inside BEGIN/COMMIT (ROLLBACK on a throw). For work that
 * needs several statements to see each other, e.g. a lock followed by a conditional insert;
 * single statements belong on kmQuery.
 */
export async function kmTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
	const pool = await getAppPool();
	const client = await pool.connect();
	let broken: Error | undefined;
	try {
		await client.query('BEGIN');
		const result = await fn(client);
		await client.query('COMMIT');
		return result;
	} catch (e) {
		// A failed ROLLBACK leaves the connection in an unknown state: destroy it.
		await client.query('ROLLBACK').catch((r: Error) => {
			broken = r;
		});
		throw e;
	} finally {
		client.release(broken);
	}
}

interface KmTier {
	log2_m: number;
	min_zoom: number;
	distance_m: number;
}

// km_tiers is small and changes only on an admin tier edit (which already
// mandates a pruner rebuild). Cache it for the process lifetime so the hot MVT
// path resolves zoom->level without a per-tile read; restart picks up edits.
let tierCache: KmTier[] | null = null;

export async function getTiers(): Promise<KmTier[]> {
	if (!tierCache) {
		const r = await kmQuery<KmTier>(
			'SELECT log2_m, min_zoom, distance_m FROM km_tiers ORDER BY log2_m DESC'
		);
		tierCache = r.rows;
	}
	return tierCache;
}

/**
 * The `detail` tolerance (metres) the client shows for a tier: the pruner's
 * per-level DP epsilon (`distance_m`) scaled by densityFactor (null/≤0 → 1),
 * floored at 1 so the 8 m finest tier never rounds to "0m". Factored out so the
 * zoom-pick (resolvePrunedTier) and the bbox step-down (queryLodTrack, which
 * needs the tolerance for an already-chosen level, not a zoom) report it the
 * same way.
 */
function tierTolerance(distanceM: number, densityFactor: number | null): number {
	const factor = densityFactor && densityFactor > 0 ? densityFactor : 1;
	return Math.max(1, distanceM * factor);
}

/**
 * Resolve the pruned-MVT tier for a zoom: the finest LOD whose min_zoom <= zoom
 * (matching the old `ORDER BY lod_level DESC LIMIT 1` CTE), plus the snap grid
 * size for that level. The level is inlined as a literal by buildPrunedMvtQuery
 * so the per-level partial GiST indexes can be matched.
 */
export async function resolvePrunedTier(
	z: number,
	densityFactor: number | null
): Promise<{ level: number; tolerance: number }> {
	const tiers = await getTiers();
	let match: KmTier | undefined;
	for (const t of tiers) {
		// Finest qualifying tier. Keys are log2(distance_m), so finest = LOWEST.
		if (t.min_zoom <= z && (!match || t.log2_m < match.log2_m)) {
			match = t;
		}
	}
	if (!match) {
		// No tier qualifies (zoom below the coarsest min_zoom) — use the coarsest.
		match = tiers[0];
	}
	return { level: match.log2_m, tolerance: tierTolerance(match.distance_m, densityFactor) };
}

/**
 * Like kmQuery but raises the statement timeout to 30 s for this one query
 * (SET LOCAL inside a transaction, auto-reverts on commit). For heavy reads
 * that can exceed the 5 s pool default — e.g. MVT generation over a dense or
 * cold tile. Mirrors the legacy MVT path on the traccar pool.
 */
export async function kmQueryLong<R extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params?: unknown[],
	/**
	 * jit: false sets `jit = off` for this query only (wins over jitAboveCost).
	 * jitAboveCost raises jit_above_cost for this query only (non-negative integer). signal: an abort cancels the
	 * running statement on the server (pg_cancel_backend) and rejects with an AbortError;
	 * without it a client gone away left the query running to its end.
	 */
	opts: { jit?: boolean; jitAboveCost?: number; signal?: AbortSignal } = {}
): Promise<pg.QueryResult<R>> {
	const { signal } = opts;
	const { jitAboveCost } = opts;
	if (jitAboveCost !== undefined && !(Number.isInteger(jitAboveCost) && jitAboveCost >= 0)) {
		throw new RangeError(`jitAboveCost must be a non-negative integer, got ${jitAboveCost}`);
	}
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
	const pool = await getAppPool();
	const client = await pool.connect();
	const pid = (client as unknown as { processID: number }).processID;
	// The cancel waits for a pool connection like any query. By the time it runs, this
	// query may have ended and the backend be running another request's: cancel only
	// while the backend still carries this transaction's name.
	const tag = `kmq-${crypto.randomUUID()}`;
	const cancel = () => {
		pool
			.query(
				'SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pid = $1 AND application_name = $2',
				[pid, tag]
			)
			.catch(() => {});
	};
	signal?.addEventListener('abort', cancel, { once: true });
	let broken: Error | undefined;
	try {
		// One round trip: a simple query may carry several statements.
		await client.query(
			`BEGIN; SET LOCAL statement_timeout = '30s'; SET LOCAL application_name = '${tag}'${opts.jit === false ? '; SET LOCAL jit = off' : jitAboveCost !== undefined ? `; SET LOCAL jit_above_cost = ${jitAboveCost}` : ''}`
		);
		// An abort before the name was set found nothing to cancel.
		if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
		// work_mem is no longer bumped per-query. It's a role-level default
		// (ALTER ROLE kalamaps_user SET work_mem='128MB'), so the dense snap-to-grid
		// dedup sort inherits a budget large enough not to spill — and so does every
		// other read path, instead of whack-a-mole SET LOCAL per slow query. The pool
		// caps concurrency at 30, so the total allocation stays bounded.
		const r = await client.query<R>(text, params);
		await client.query('COMMIT');
		return r;
	} catch (e) {
		// A failed ROLLBACK leaves the connection in an unknown state: destroy it.
		await client.query('ROLLBACK').catch((r: Error) => {
			broken = r;
		});
		if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
		throw e;
	} finally {
		signal?.removeEventListener('abort', cancel);
		client.release(broken);
	}
}

// ── LOD track loading (shared by /api/trip-replay and /tripshare track) ─────

/** A track point in the client playback shape (ts epoch ms, speed km/h). */
export interface LodTrackPoint {
	ts: number;
	lat: number;
	lng: number;
	speed: number;
	course: number;
	alt: number;
}

/** km_tiers → the client zoom-bracket config (bracket change → refetch). */
export async function getLayerConfig(): Promise<
	{ minZoom: number; maxZoom: number; layerName: string }[]
> {
	const tiers = await getTiers();
	return tiers.map((t, i) => ({
		minZoom: t.min_zoom,
		maxZoom: i + 1 < tiers.length ? tiers[i + 1].min_zoom : 24,
		layerName: `${t.distance_m}m`
	}));
}

// Viewport-patch (bbox) row ceiling. A bbox query at the zoom-resolved tier that
// returns more than this drops two levels and retries (queryLodTrack), so a
// client patch stays bounded however dense the view. 60k clears the measured
// worst case (~42k rows at level 7 over a 4×4.5 km bbox / 434 disjoint
// visits) with headroom, and caps a pathological zoom-19-over-the-world request
// the un-capped window query never did.
const BBOX_ROW_CAP = 60_000;

// Window (no-bbox) row ceiling — same step-down, applied to the mode that had no
// ceiling at all. It binds two callers that ask for a fine window: point-route,
// which loads a whole trip at the finest tier, and trip-replay's playhead patch
// over its 24 h inner window.
//
// Measured over km_pruned with the 15-min gap rule /extent uses: 102,009 runs,
// median 1 fix, p95 940, p99 4,094, max 49,101 (1,011 min
// at 0.81 fixes/s, a long travel day, not an artefact). Runs over 2k: 2,726;
// over 5k: 726; over 10k: 115; over 25k: 3.
//
// 10k therefore steps down 115 runs of 102,009 while p99 clears it 2.4x, and it
// holds the response near 1 MB. Worked example, the largest run anyone has opened
// (624 min): 28,746 at 8 m -> 21,783 at 32 m -> 6,273 at
// 128 m. The step is TWO tiers, so it overshoots the cap rather than landing on
// it; raising this to 15k would stop that trip at 12,915 (64 m) instead.
//
// It is deliberately BELOW the bbox cap: a bbox patch is bounded by the viewport
// as well, a window is bounded only by how long someone drove.
const WINDOW_ROW_CAP = 10_000;

// Ceiling on the rows below the level that the window mode reads to choose its
// timing points (addWayPoints). 1,025 of 1,028 two-day windows of real devices
// hold fewer; a window with more is a long one and gets the level's points alone.
const WAY_ROWS_MAX = 50_000;

/**
 * LOD-thinned track for one device+range from km_pruned — the single query
 * behind both trip-replay and the public tripshare track. A row shows at this
 * zoom when its distance axis qualifies (d_log2 >= level) — same predicate as
 * the map MVT. level is a validated integer, inlined to match the per-tier
 * partial indexes; the (deviceid, d_log2, fixtime) btree serves the range scan.
 *
 * TWO modes on one query:
 *  - No bbox (overview / playhead loads): the range's true first/last fix are
 *    always included regardless of LOD — at coarse levels (the overview load
 *    uses the coarsest tier) the real start/end fixes carry a LOW d_log2 and get
 *    dropped, which would start the overview/playhead mid-trip and short the
 *    timeline. Points from below the level are added where an even pace between
 *    two of them would misplace the car in time (addWayPoints).
 *  - bbox (viewport patch): an exact-geometry filter riding the per-level
 *    partial GiST index (km_pruned_geom_dN). MapLibre hands an UNWRAPPED bbox
 *    (west < east; either may exceed ±180 across the antimeridian); it is
 *    normalized server-side — a crossing becomes two OR-ed envelopes, width
 *    ≥ 360° drops the filter (whole world). The first/last-fix anchors are
 *    dropped (a bbox crossing has no meaningful trip endpoints), and a row cap
 *    with a two-level step-down bounds the patch (see BBOX_ROW_CAP). `detail`
 *    reports the ACHIEVED tier after any step-down.
 */
/**
 * Fetch at `startLevel`; while the result exceeds `cap`, step two tiers COARSER
 * and retry. Keys are log2(distance_m), so coarser counts UP and the ceiling is
 * the coarsest tier in km_tiers (getTiers is DESC-sorted). The caller's query
 * must carry `LIMIT cap + 1` — that extra row is the overflow probe.
 *
 * Shared by both modes of queryLodTrack. It was written for bbox patches and
 * lived inside that branch, which left the window mode with no ceiling at all:
 * the one path where a single response can be a whole travel day.
 */
async function stepDownToCap(
	runAtLevel: (lvl: number) => Promise<{ rows: LodTrackPoint[] }>,
	startLevel: number,
	cap: number,
	ctx: { mode: 'bbox' | 'window'; deviceId: number }
): Promise<{ rows: LodTrackPoint[]; achievedLevel: number }> {
	const tiers = await getTiers();
	const coarsest = tiers[0].log2_m;
	let achievedLevel = startLevel;
	for (;;) {
		const r = await runAtLevel(achievedLevel);
		if (r.rows.length <= cap) return { rows: r.rows, achievedLevel };
		if (achievedLevel >= coarsest) {
			// The coarsest tier still overflows — effectively unreachable
			// (a single device's coarsest tier is ~13k). Truncate rather than dump.
			logger.warn('queryLodTrack: coarsest tier exceeds row cap, truncating', {
				mode: ctx.mode,
				deviceId: ctx.deviceId,
				level: achievedLevel,
				count: r.rows.length
			});
			return { rows: r.rows.slice(0, cap), achievedLevel };
		}
		achievedLevel = Math.min(coarsest, achievedLevel + 2);
	}
}

export async function queryLodTrack(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	zoom: number,
	bbox?: { west: number; south: number; east: number; north: number } | null,
	/** An abort cancels the running statement (see kmQueryLong). */
	signal?: AbortSignal
): Promise<{ positions: LodTrackPoint[]; level: number; detail: string }> {
	const { level, tolerance } = await resolvePrunedTier(zoom, null);
	if (!Number.isInteger(level)) throw new Error('tier resolution failed');

	if (!bbox) {
		const inWindow = `server_id = $1
			  AND deviceid = $2
			  AND fixtime >= $3::timestamptz
			  AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)`;
		const readWindow = (levelSql: string, limit: number) =>
			kmQueryLong<LodTrackPoint>(
				`
			SELECT
				(EXTRACT(EPOCH FROM fixtime) * 1000)::float8  AS ts,
				ST_Y(geom)::float                             AS lat,
				ST_X(geom)::float                             AS lng,
				COALESCE(speed, 0)::float * 1.852             AS speed,
				COALESCE(course, 0)::float                    AS course,
				COALESCE(altitude, 0)::float                  AS alt
			FROM km_pruned
			WHERE ${inWindow}
			  AND ${levelSql}
			ORDER BY fixtime
			LIMIT ${limit}
		`,
				[serverId, deviceId, from.toISOString(), to.toISOString()],
				{ signal }
			);
		// The two anchor subqueries survive a step-down deliberately: they are why
		// an overview/playhead window starts and ends on the range's REAL first and
		// last fix rather than mid-trip, and that is true at every tier.
		const runWindowAtLevel = (lvl: number) =>
			readWindow(
				`(
			    d_log2 >= ${lvl}
			    OR fixtime = (SELECT min(fixtime) FROM km_pruned WHERE ${inWindow})
			    OR fixtime = (SELECT max(fixtime) FROM km_pruned WHERE ${inWindow})
			  )`,
				WINDOW_ROW_CAP + 1
			);

		const { rows, achievedLevel } = await stepDownToCap(runWindowAtLevel, level, WINDOW_ROW_CAP, {
			mode: 'window',
			deviceId
		});
		const tiers = await getTiers();
		let positions = rows;
		// Tiers are DESC-sorted: below the last one there is nothing to read.
		if (achievedLevel > tiers[tiers.length - 1].log2_m) {
			const rest = await readWindow(`d_log2 < ${achievedLevel}`, WAY_ROWS_MAX + 1);
			if (rest.rows.length <= WAY_ROWS_MAX) {
				positions = addWayPoints(rows, rest.rows, WINDOW_ROW_CAP);
			}
		}
		const achieved = tiers.find((t) => t.log2_m === achievedLevel);
		return {
			positions,
			level: achievedLevel,
			// The ACHIEVED tier, not the requested one — the client renders this string
			// and its bracket bookkeeping keys off `level`, so a silent step-down would
			// have it believe it holds finer detail than it does.
			detail: `${Math.round(achieved ? tierTolerance(achieved.distance_m, null) : tolerance)}m`
		};
	}

	// ── Viewport-patch (bbox) mode ──────────────────────────────────────────
	// Clamp latitude to the valid range; an inverted/degenerate band selects
	// nothing. Report the zoom-resolved tier so client bracket bookkeeping is
	// unchanged (no step-down happened).
	const south = Math.max(-90, Math.min(90, bbox.south));
	const north = Math.max(-90, Math.min(90, bbox.north));
	if (south >= north) {
		return { positions: [], level, detail: `${Math.round(tolerance)}m` };
	}

	// Longitude: shift west into [-180, 180) (east follows by the same k·360, so
	// the window keeps its width) and build the envelope predicate. Width ≥ 360°
	// is the whole world — no spatial filter, only the row cap guards it. bbox
	// edges are caller-supplied, so they bind as params, never interpolated; the
	// fixed ±180 antimeridian seam stays a literal.
	let bboxSql = '';
	const bboxParams: number[] = [];
	if (bbox.east - bbox.west < 360) {
		const k = Math.floor((bbox.west + 180) / 360);
		const west = bbox.west - k * 360; // ∈ [-180, 180)
		const east = bbox.east - k * 360; // ∈ (west, west + 360)
		if (east <= 180) {
			// One envelope, wholly inside the canonical lng range.
			bboxParams.push(west, south, east, north);
			bboxSql = 'AND geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)';
		} else {
			// Antimeridian crossing → split at ±180 into two OR-ed envelopes.
			bboxParams.push(west, south, north, east - 360);
			bboxSql =
				'AND (geom && ST_MakeEnvelope($5, $6, 180, $7, 4326)' +
				' OR geom && ST_MakeEnvelope(-180, $6, $8, $7, 4326))';
		}
	}

	const baseParams = [serverId, deviceId, from.toISOString(), to.toISOString(), ...bboxParams];
	const runAtLevel = (lvl: number) =>
		kmQueryLong<LodTrackPoint>(
			`
			SELECT
				(EXTRACT(EPOCH FROM fixtime) * 1000)::float8  AS ts,
				ST_Y(geom)::float                             AS lat,
				ST_X(geom)::float                             AS lng,
				COALESCE(speed, 0)::float * 1.852             AS speed,
				COALESCE(course, 0)::float                    AS course,
				COALESCE(altitude, 0)::float                  AS alt
			FROM km_pruned
			WHERE server_id = $1
			  AND deviceid = $2
			  AND fixtime >= $3::timestamptz
			  AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			  AND d_log2 >= ${lvl}
			  ${bboxSql}
			ORDER BY fixtime
			LIMIT ${BBOX_ROW_CAP + 1}
		`,
			baseParams,
			{ signal }
		);

	const { rows, achievedLevel } = await stepDownToCap(runAtLevel, level, BBOX_ROW_CAP, {
		mode: 'bbox',
		deviceId
	});
	const achieved = (await getTiers()).find((t) => t.log2_m === achievedLevel);
	return {
		positions: rows,
		level: achievedLevel,
		detail: `${Math.round(tierTolerance(achieved ? achieved.distance_m : tolerance, null))}m`
	};
}

/**
 * Trip distance for a window, in km: the chord sum over EVERY km_pruned row in
 * [from, to], i.e. full detail across all tiers. The same figure queryTripStats
 * reports and Pulse sums per day.
 *
 * Summing a TIER is LOD-dependent: the pruner thins points per zoom tier, so a
 * client-side sum over the loaded points shrinks the more it is zoomed out
 * (measured 10 km vs 1410 km for the same month at two LOD levels). Summing all
 * rows is not: it is the pruner's own full-detail track, already despiked and
 * dejittered.
 *
 * Not Traccar's `totalDistance`: that counter is the raw chord sum of every
 * stored fix, so it counts GPS jitter, restarts from 0 when Traccar has no
 * cached last position, and multiplies on a device whose replayed log
 * interleaves with the live stream.
 *
 * Returns null for fewer than two rows; the caller then falls back to its
 * point-based estimate.
 */
export async function queryWindowDistanceKm(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<number | null> {
	const r = await kmQueryLong<{ points: number; distance_m: number | null }>(
		`
		SELECT count(*)::int AS points, sum(ST_DistanceSphere(geom, prev_geom)) AS distance_m
		FROM (
			SELECT geom, lag(geom) OVER (ORDER BY fixtime) AS prev_geom
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		) s`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
	const row = r.rows[0];
	if (!row || row.points < 2) return null;
	return (row.distance_m ?? 0) / 1000;
}

/**
 * Extent of the trip containing `at`: walk out from that instant to the first
 * silence longer than `gapS` on each side.
 *
 * Server-side because neither client-side alternative is sound. Resolving it
 * from a TIER makes the answer depend on how much GROUND the device covered —
 * a stop-start session leaves almost no survivors at any coarse tier (a
 * 3.5 h session: 2 rows at 256 m against 193 at 8 m), so the walk finds a boundary
 * wherever the tier happens to thin out. Resolving it from a fixed probe WINDOW
 * caps the answer at the window: a trip longer than the probe reports the probe's
 * own edge as its start. Both clip a real trip and neither can tell that it did.
 *
 * Here a gap is an absence of fixes at FULL detail, which is what "stopped"
 * actually means. A parked vehicle still leaves dwell beads (t_log2 set), so
 * gaps are measured over every row, as PULSE_TRIPS_SQL does; but the extent
 * returned is the run's first and last row that is not a bead, as the Drives
 * row reports it (a bead less than the gap before departure is not the start).
 *
 * Scans expand outward (SPAN_STEPS) rather than opening one wide window: the
 * (server_id, deviceid, fixtime) index makes a bounded range cheap, and most
 * trips resolve inside the first step. `truncated` marks a run still going at
 * the last step's edge — the caller then knows the extent is a floor, not a
 * measurement.
 */
const EXTENT_SPAN_STEPS_H = [6, 24, 72];

/** Trip totals, measured over FULL detail regardless of what the map draws. */
export interface TripStats {
	points: number;
	distanceKm: number;
	durationS: number;
	movingS: number;
	maxKmh: number;
	avgKmh: number;
	avgMovingKmh: number;
}

/**
 * Totals for [from, to] at full detail.
 *
 * Server-side because the line is LOD'd and the totals must not be: deriving them
 * from the drawn geometry makes distance a chord sum over whatever tier happens to
 * be on screen and maxKmh the max of that tier's surviving samples — which is how
 * a 22.5 km trip reported avg 96 km/h against max 78. Totals answered here change
 * only when the trip changes, never when the camera moves.
 *
 * `movingS` sums the gap ENDING at each fix above MOVING_KMH, matching what the
 * client computed before, so the panel's Moving/Stopped split is unchanged.
 *
 * `around` (a share link's hidden ends): a fix in a circle is not counted, and a
 * step with one of its two fixes there adds nothing.
 */
const MOVING_KMH = 3;

export async function queryTripStats(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	around: readonly Circle[] = []
): Promise<TripStats | null> {
	const r = await kmQueryLong<{
		points: number;
		distance_m: number | null;
		duration_s: number | null;
		moving_s: number | null;
		max_kmh: number | null;
	}>(
		`
		WITH s AS (
			SELECT fixtime, geom,
			       COALESCE(speed, 0)::float * 1.852 AS kmh,
			       ${inCirclesSql('geom', 5)} AS hidden
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		), steps AS (
			SELECT fixtime, geom, kmh, hidden,
			       lag(geom) OVER w    AS prev_geom,
			       lag(fixtime) OVER w AS prev_ft,
			       hidden OR lag(hidden) OVER w AS cut
			FROM s
			WINDOW w AS (ORDER BY fixtime)
		)
		SELECT (count(*) FILTER (WHERE NOT hidden))::int            AS points,
		       sum(ST_DistanceSphere(geom, prev_geom)) FILTER (WHERE NOT cut) AS distance_m,
		       extract(epoch FROM max(fixtime) - min(fixtime))::float8 AS duration_s,
		       (sum(CASE WHEN kmh >= ${MOVING_KMH}
		                 THEN extract(epoch FROM fixtime - prev_ft) END)
		           FILTER (WHERE NOT cut))::float8                  AS moving_s,
		       max(kmh) FILTER (WHERE NOT hidden)                   AS max_kmh
		FROM steps`,
		[serverId, deviceId, from.toISOString(), to.toISOString(), ...circleParams(around)]
	);
	const row = r.rows[0];
	if (!row || row.points < 2) return null;

	// Same full-detail chord sum as queryWindowDistanceKm (see there for why not
	// Traccar's totalDistance), computed in this scan rather than a second one.
	const distanceKm = (row.distance_m ?? 0) / 1000;
	const durationS = row.duration_s ?? 0;
	const movingS = row.moving_s ?? 0;
	return {
		points: row.points,
		distanceKm,
		durationS,
		movingS,
		maxKmh: row.max_kmh ?? 0,
		avgKmh: durationS > 0 ? (distanceKm / durationS) * 3600 : 0,
		avgMovingKmh: movingS > 0 ? (distanceKm / movingS) * 3600 : 0
	};
}

export async function resolveTripExtent(
	serverId: string,
	deviceId: number,
	at: Date,
	gapS: number
): Promise<{ from: Date; to: Date; truncated: boolean } | null> {
	const sql = `
		WITH w AS (
			SELECT fixtime, t_log2,
			       fixtime - lag(fixtime) OVER (ORDER BY fixtime) AS gap
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
		)
		SELECT b.*,
		       (SELECT max(fixtime) FROM w WHERE b.next_start IS NULL OR fixtime < b.next_start) AS run_end,
		       -- First / last row of the run that is not a dwell bead (null: beads only).
		       (SELECT min(fixtime) FROM w WHERE t_log2 IS NULL
		          AND (b.run_start IS NULL OR fixtime >= b.run_start)
		          AND (b.next_start IS NULL OR fixtime < b.next_start)) AS first_move,
		       (SELECT max(fixtime) FROM w WHERE t_log2 IS NULL
		          AND (b.run_start IS NULL OR fixtime >= b.run_start)
		          AND (b.next_start IS NULL OR fixtime < b.next_start)) AS last_move
		FROM (SELECT
			-- a row whose preceding gap exceeds the threshold STARTS a run
			(SELECT max(fixtime) FROM w WHERE fixtime <= $5::timestamptz AND gap > $6 * interval '1s') AS run_start,
			(SELECT min(fixtime) FROM w WHERE fixtime >  $5::timestamptz AND gap > $6 * interval '1s') AS next_start,
			(SELECT min(fixtime) FROM w) AS win_first,
			(SELECT max(fixtime) FROM w) AS win_last) b`;

	for (let i = 0; i < EXTENT_SPAN_STEPS_H.length; i++) {
		const halfMs = EXTENT_SPAN_STEPS_H[i] * 3600_000;
		const lo = new Date(at.getTime() - halfMs);
		const hi = new Date(at.getTime() + halfMs);
		const r = await kmQuery<{
			run_start: Date | null;
			next_start: Date | null;
			win_first: Date | null;
			win_last: Date | null;
			run_end: Date | null;
			first_move: Date | null;
			last_move: Date | null;
		}>(sql, [serverId, deviceId, lo.toISOString(), hi.toISOString(), at.toISOString(), gapS]);
		const row = r.rows[0];
		if (!row?.win_first || !row.win_last) return null;
		const winFirst = new Date(row.win_first);
		const winLast = new Date(row.win_last);
		const gapMs = gapS * 1000;

		// A side is resolved either by an in-window boundary, or by more than gapS
		// of scanned silence before the first / after the last fix — that silence IS
		// the boundary. Unresolved means the run was still going where the scan
		// stopped, which is the one case that must widen instead of answering.
		const startResolved = row.run_start !== null || winFirst.getTime() - lo.getTime() > gapMs;
		const endResolved = row.next_start !== null || hi.getTime() - winLast.getTime() > gapMs;
		const last = i === EXTENT_SPAN_STEPS_H.length - 1;
		if (!last && !(startResolved && endResolved)) continue;

		// The run edges decide `truncated` above; the answer is trimmed to the
		// non-bead rows inside them, falling back to the edge for a beads-only run.
		const runFrom = row.run_start ? new Date(row.run_start) : winFirst;
		const runTo = row.run_end ? new Date(row.run_end) : winLast;
		return {
			from: row.first_move ? new Date(row.first_move) : runFrom,
			to: row.last_move ? new Date(row.last_move) : runTo,
			truncated: !startResolved || !endResolved
		};
	}
	return null;
}

// Leg B (raw km_positions) is bounded to this many ms so a stalled pruner can
// never turn the tail into an unthinned dump. Past the pruned front raw can
// never be older than the pruning cadence, so in normal operation this clamp
// never bites — it is a safety net, not a boundary (see queryLiveTail).
const LIVE_TAIL_MAX_MS = 6 * 60 * 60 * 1000;
const LIVE_TAIL_MAX_POINTS = 1000;
// Leg A (pruned beads) row ceiling so an edge/degenerate device can never dump
// the whole pruned history into the tail. Dwell keepalive beads land at the
// coarsest T tier (~3840 s = the 64-min bucket), so 5000 rows ≈ 7 months of
// PURE dwell — a ceiling nothing real reaches (a 43 h hole
// was ~40 beads). Applied as ORDER BY fixtime DESC LIMIT (keep the NEWEST).
const LIVE_TAIL_MAX_PRUNED = 5000;

/**
 * Evenly stride-downsample an ascending point list to at most `max`, always
 * keeping the LAST row (the live edge). Pure and unit-tested: it is the single
 * thinning rule applied to queryLiveTail's merged two-leg result.
 */
export function downsampleTail(rows: LodTrackPoint[], max: number): LodTrackPoint[] {
	if (rows.length <= max) return rows;
	const stride = Math.ceil(rows.length / max);
	const out: LodTrackPoint[] = [];
	for (let i = 0; i < rows.length; i += stride) out.push(rows[i]);
	if (out[out.length - 1] !== rows[rows.length - 1]) out.push(rows[rows.length - 1]);
	return out;
}

/**
 * Project raw Traccar /positions rows (the /tripshare Leg C prefill) to
 * LodTrackPoint, keeping ONLY fixes strictly newer than `afterTs`, ascending.
 * Pure + unit-tested — the single Traccar→LodTrackPoint rule:
 *   - speed is Traccar KNOTS → km/h (*1.852), the SAME conversion the DB legs
 *     apply, so a mixed DB+Traccar tail is in one unit
 *   - missing speed/course/altitude default to 0 (Traccar omits idle fields)
 *   - fixTime → epoch-ms `ts`, which also drives the `> afterTs` filter, so the
 *     prefill never re-adds a fix already in the tail (a bad/absent fixTime →
 *     NaN, dropped by the same `>` test)
 *
 * `afterTs` is the ts of the LAST point already in the response after the DB
 * tail append; since that point is itself clamped to the share's view_from, a
 * `> afterTs` fix is always inside the share window too.
 */
export function projectTraccarTail(raw: TraccarPosition[], afterTs: number): LodTrackPoint[] {
	return raw
		.map((p) => ({
			ts: new Date(p.fixTime).getTime(),
			lat: p.latitude,
			lng: p.longitude,
			speed: (p.speed ?? 0) * 1.852,
			course: p.course ?? 0,
			alt: p.altitude ?? 0
		}))
		.filter((p) => p.ts > afterTs)
		.sort((a, b) => a.ts - b.ts);
}

/**
 * Where the raw leg of the live tail starts: at the pruned front, but never before
 * `afterTs`. A device whose front is older than the window of a share link would
 * otherwise send the fixes from before it.
 */
export function rawTailFrom(afterTs: number, prunedFront: number | null, toMs: number): number {
	return Math.max(afterTs, prunedFront ?? afterTs, toMs - LIVE_TAIL_MAX_MS);
}

/**
 * Live-edge filler for (afterTs, to], where afterTs is the LOD result's LAST
 * point — the fixes newer than what queryLodTrack already returned. TWO legs,
 * concatenated ascending then stride-downsampled (downsampleTail) to
 * LIVE_TAIL_MAX_POINTS:
 *
 *   Leg A — km_pruned, ALL depths, (afterTs, min(prunedFront, to)]. The LOD result is
 *     anchored at the COARSE tier; a DWELLING device barely moves, so the pruner
 *     emits only fine-level keepalive beads and the coarse front can trail the
 *     true pruned front by days. Leg A closes that coarse-front → pruned-front
 *     span with the beads (geom via ST_Y/ST_X — km_pruned stores geom, not
 *     lat/lon). Bounded by LIVE_TAIL_MAX_PRUNED.
 *   Leg B — km_positions, raw, (max(prunedFront, to-6h), to]. The raw fixes
 *     fresher than the pruned front (the pruner trails the loader by its
 *     cadence). Anchored at the pruned front, so the 6 h clamp is a pure safety
 *     net rather than the hole-maker it was as a single-leg anchor.
 *
 * A live /tripshare of a DWELLING device showed a dead
 * live edge despite the "LIVE has no gap" tail append. The old single raw leg
 * anchored fromMs = max(lodLastTs, to-6h): the device had its raw+pruned front
 * minutes old but a coarse d0 front ~43 h back, so that ~43 h span
 * up to now-6h fell in NEITHER the LOD result NOR the tail: an
 * uncovered hole in EVERY overview response of the share. Leg A now fills it.
 * A device with all fronts within minutes masked the bug in earlier testing.
 *
 * Strict `>` boundaries everywhere (and the same (0,0)/is_spike guards as the
 * LOD and old tail) so the legs and the LOD result never duplicate a fix.
 */
export async function queryLiveTail(
	serverId: string,
	deviceId: number,
	afterTs: number,
	to: Date
): Promise<LodTrackPoint[]> {
	// The device's TRUE pruned front (all depths) — cheap on the
	// (server_id, deviceid, fixtime) index. This is the Leg A / Leg B seam and
	// is independent of where the coarse-anchored LOD result happened to end.
	const frontRes = await kmQuery<{ front: number | null }>(
		`SELECT (EXTRACT(EPOCH FROM max(fixtime)) * 1000)::float8 AS front
		 FROM km_pruned WHERE server_id = $1 AND deviceid = $2`,
		[serverId, deviceId]
	);
	const prunedFront = frontRes.rows[0]?.front ?? null;

	// Leg A — pruned beads across (afterTs, prunedFront], NO d_log2 filter so
	// the dwell fine-tier beads (dropped by the coarse LOD) are included. DESC
	// LIMIT keeps the NEWEST rows if the ceiling is ever hit, then re-sort ASC.
	let legA: LodTrackPoint[] = [];
	if (prunedFront != null && prunedFront > afterTs) {
		const rA = await kmQuery<LodTrackPoint>(
			`SELECT
				(EXTRACT(EPOCH FROM fixtime) * 1000)::float8 AS ts,
				ST_Y(geom)::float                            AS lat,
				ST_X(geom)::float                            AS lng,
				COALESCE(speed, 0)::float * 1.852            AS speed,
				COALESCE(course, 0)::float                   AS course,
				COALESCE(altitude, 0)::float                 AS alt
			FROM km_pruned
			WHERE server_id = $1
			  AND deviceid = $2
			  AND fixtime > $3::timestamptz
			  AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			ORDER BY fixtime DESC
			LIMIT ${LIVE_TAIL_MAX_PRUNED}`,
			[
				serverId,
				deviceId,
				new Date(afterTs).toISOString(),
				new Date(Math.min(prunedFront, to.getTime())).toISOString()
			]
		);
		legA = rA.rows.reverse();
	}

	// Leg B — raw fixes fresher than the pruned front. When prunedFront is null
	// (device has no pruned rows) fall back to afterTs; the 6 h clamp then bites
	// as the outer bound, matching the old single-leg behaviour.
	const legBFromMs = rawTailFrom(afterTs, prunedFront, to.getTime());
	let legB: LodTrackPoint[] = [];
	if (legBFromMs < to.getTime()) {
		const rB = await kmQuery<LodTrackPoint>(
			`SELECT
				(EXTRACT(EPOCH FROM fixtime) * 1000)::float8 AS ts,
				lat::float                                   AS lat,
				lon::float                                   AS lng,
				COALESCE(speed, 0)::float * 1.852            AS speed,
				COALESCE(course, 0)::float                   AS course,
				COALESCE(altitude, 0)::float                 AS alt
			FROM km_positions
			WHERE server_id = $1
			  AND deviceid = $2
			  AND fixtime > $3::timestamptz
			  AND fixtime <= $4::timestamptz
			  AND NOT (lon = 0 AND lat = 0)
			  AND is_spike IS NOT TRUE
			ORDER BY fixtime`,
			[serverId, deviceId, new Date(legBFromMs).toISOString(), to.toISOString()]
		);
		legB = rB.rows;
	}

	return downsampleTail([...legA, ...legB], LIVE_TAIL_MAX_POINTS);
}

// The live edge (queryLiveTail Legs A/B + the Leg C prefill below) is appended
// to a track response only when the request's upper bound reaches the present.
// A `to` a hair behind wall-clock now — client/server skew, or a `to = new
// Date()` that serialized a moment before the query runs — still counts as live:
// the 60 s grace is the SAME envelope /tripshare's wantsLiveTail gate has always
// used, now shared so /trip-replay reaches-now the same way.
export const LIVE_EDGE_GATE_MS = 60_000;

/**
 * True when a track window's upper bound `toMs` reaches "now" (within
 * LIVE_EDGE_GATE_MS) — i.e. the request asks up to the present, so the live edge
 * must be appended. Pure; the caller supplies `nowMs` (Date.now()).
 */
export function reachesLiveEdge(toMs: number, nowMs: number): boolean {
	return toMs >= nowMs - LIVE_EDGE_GATE_MS;
}

// ── Leg C: recent-Traccar prefill (the live edge's pipeline-independent tail) ──
// Shared by BOTH live-edge consumers — the public /tripshare track and the
// authenticated /trip-replay endpoint — so there is ONE prefill path, one cache,
// one window rule (house rule: same live edge, same module). Route-local in the
// /tripshare track route originally; hoisted here beside queryLiveTail (Legs A/B)
// when /trip-replay became the second consumer.

// Leg C prefill window: FIXED (now-30min, now], device-level and
// token/window-independent (every consumer of a device sees the same recent
// Traccar positions; each then applies its own projectTraccarTail(afterTs)
// filter, which is what anchors the prefill to that request's actual edge). 30
// min covers the measured steady-state DB lag envelope (p90 ~10 min, max ~13
// min) with headroom while staying hard-bounded per the
// no-unbounded-range JVM rule; a loader outage longer than this stays holey
// until ingestion catches up — by design, the window bounds Traccar's cost, not
// the outage.
const PREFILL_WINDOW_MS = 30 * 60_000;
// Fan-out bound. /tripshare is anonymous and N viewers of one share poll their
// track endpoint every ~15 s; without a cache each poll is a Traccar fetch per
// device (and /trip-replay's overview/inner refetches pile onto the same key).
// This collapses all callers of a (server, device) onto AT MOST one upstream
// fetch per TTL. The promise is cached BEFORE it resolves, so a burst of
// concurrent polls coalesces onto the single in-flight request.
const PREFILL_TTL_MS = 5_000;
const prefillCache = new Map<string, { at: number; data: TraccarPosition[]; inflight: boolean }>();

/**
 * Recent raw Traccar positions for one device over the fixed prefill window,
 * short-TTL memoized (see PREFILL_TTL_MS). Raw (not projected) so each caller can
 * run its own projectTraccarTail(afterTs) filter over the shared result.
 *
 * LAZY by design: a track response must never wait on Traccar — deliver the
 * DB edge now, let Traccar's answer ride the NEXT poll. The call returns the
 * last-known raw window synchronously (empty on a device's first view) and,
 * when the entry is stale, kicks a background refresh that lands in the cache
 * for the poll that follows (~15 s later). A failed refresh keeps the previous
 * data and retries on the next stale call — a stale edge beats a 500, and an
 * absent one beats a slow response.
 */
export function prefillDevice(relay: RelayTarget, deviceId: number): TraccarPosition[] {
	const key = `${relay.serverId}:${deviceId}`;
	let e = prefillCache.get(key);
	if (!e) {
		e = { at: 0, data: [], inflight: false };
		prefillCache.set(key, e);
	}
	if (!e.inflight && Date.now() - e.at >= PREFILL_TTL_MS) {
		e.inflight = true;
		const to = new Date();
		const from = new Date(to.getTime() - PREFILL_WINDOW_MS);
		const entry = e;
		void fetchTraccarWindow(relay, [deviceId], from, to)
			.then((raw) => {
				entry.data = raw;
				entry.at = Date.now();
			})
			.catch((err) => {
				entry.at = Date.now(); // failed refresh still paces the retry to the TTL
				logger.warn('live edge: Leg C prefill refresh failed', {
					deviceId,
					message: err instanceof Error ? err.message : String(err)
				});
			})
			.finally(() => {
				entry.inflight = false;
			});
	}
	return e.data;
}
