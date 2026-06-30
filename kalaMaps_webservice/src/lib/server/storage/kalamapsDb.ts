import pg from 'pg';
import { env } from '$env/dynamic/private';
import { dbConfig } from '$lib/server/config';
import { logger } from '$lib/logger';
import { hashPassword } from '$lib/server/security/password';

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
	-- prepared, NOT yet enforced anywhere (no write surface to gate)
	readonly boolean NOT NULL DEFAULT false,
	-- prepared: non-interactive worker accounts (pruner/fuposta API access);
	-- excluded from login and from the admin user list
	service boolean NOT NULL DEFAULT false,
	oidc_issuer text,
	oidc_sub text,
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

-- migration: the table shipped briefly as km_devices_meta
ALTER TABLE IF EXISTS km_devices_meta RENAME TO km_devices;

-- Device registry, keyed (server_id, device_id). server_id is the km_connections
-- slug — the multi-server key ('traccar' is the single server today).
CREATE TABLE IF NOT EXISTS km_devices (
	server_id text NOT NULL DEFAULT 'traccar',
	device_id bigint NOT NULL,
	name text NOT NULL,
	disabled boolean NOT NULL DEFAULT false,
	source text NOT NULL DEFAULT 'traccar',
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (server_id, device_id)
);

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

-- Per-device processing enable flags: h3 ingestion and mobility analytics are
-- opt-in per device; the pruner is always on. (Renamed proc_* -> *_enabled.)
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM information_schema.columns
	           WHERE table_name = 'km_devices' AND column_name = 'proc_h3') THEN
		ALTER TABLE km_devices RENAME COLUMN proc_h3 TO h3_enabled;
	END IF;
	IF EXISTS (SELECT 1 FROM information_schema.columns
	           WHERE table_name = 'km_devices' AND column_name = 'proc_mobista') THEN
		ALTER TABLE km_devices RENAME COLUMN proc_mobista TO mobista_enabled;
	END IF;
END $$;
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS h3_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS mobista_enabled boolean NOT NULL DEFAULT false;

-- Per-device coverage window (now-anchored, applies to all enabled services):
-- NULL = full history (now-all); a value = rolling [now - coverage_window, now].
-- the disabled flag is off. Per-service config is enable-only, not a window.
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS coverage_window interval;

-- Latest data point known for this device, from Traccar lastUpdate (the loader's
-- catch-up target). Kept fresh by the periodic device-freshness poller, NOT the
-- loader. A stale value just means no new work is seen until the next poll.
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS last_fixtime timestamptz;

-- High-priority flag: the loader catches devices up oldest-first (by loaded
-- frontier); a priority device jumps that queue and loads first.
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS priority boolean NOT NULL DEFAULT false;

-- Migrate a pre-existing km_devices/km_device_access (single-col PKs, no
-- server_id/kind, built before this rework) to the composite shape above.
-- Idempotent: columns via ADD IF NOT EXISTS; the PK/FK swap is guarded so it
-- runs exactly once (when server_id is not yet part of km_devices' PK). Existing
-- grant rows backfill as server_id='traccar', kind='allow'.
ALTER TABLE km_devices ADD COLUMN IF NOT EXISTS server_id text NOT NULL DEFAULT 'traccar';
-- seeded_at retired: the catch-up loader derives the backward edge from MIN(fixtime), not a seed flag.
ALTER TABLE km_devices DROP COLUMN IF EXISTS seeded_at;
ALTER TABLE km_device_access ADD COLUMN IF NOT EXISTS server_id text NOT NULL DEFAULT 'traccar';
ALTER TABLE km_device_access ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'allow';
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.key_column_usage
		WHERE table_name = 'km_devices' AND constraint_name = 'km_devices_pkey'
		  AND column_name = 'server_id'
	) THEN
		ALTER TABLE km_device_access DROP CONSTRAINT IF EXISTS km_device_access_device_id_fkey;
		ALTER TABLE km_device_access DROP CONSTRAINT IF EXISTS km_device_access_pkey;
		ALTER TABLE km_devices DROP CONSTRAINT IF EXISTS km_devices_pkey;
		ALTER TABLE km_devices ADD CONSTRAINT km_devices_pkey PRIMARY KEY (server_id, device_id);
		ALTER TABLE km_device_access ADD CONSTRAINT km_device_access_pkey
			PRIMARY KEY (server_id, user_id, device_id, kind);
		ALTER TABLE km_device_access ADD CONSTRAINT km_device_access_device_id_fkey
			FOREIGN KEY (server_id, device_id) REFERENCES km_devices (server_id, device_id) ON DELETE CASCADE;
	END IF;
END $$;
ALTER TABLE km_device_access DROP CONSTRAINT IF EXISTS km_device_access_kind_check;
ALTER TABLE km_device_access ADD CONSTRAINT km_device_access_kind_check CHECK (kind IN ('allow', 'block'));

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
ALTER TABLE km_connections ADD COLUMN IF NOT EXISTS last_auth_error timestamptz;

-- LOD pyramid (zoom -> lod_level + pruner D/T per tier)
CREATE TABLE IF NOT EXISTS km_tiers (
	lod_level int PRIMARY KEY,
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

-- Recurring jobs: workers self-enqueue their kinds when due
CREATE TABLE IF NOT EXISTS km_schedules (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	kind text NOT NULL,
	params jsonb NOT NULL DEFAULT '{}',
	cron text NOT NULL,
	enabled boolean NOT NULL DEFAULT true,
	last_enqueued timestamptz,
	updated_by bigint REFERENCES km_users(id) ON DELETE SET NULL
);

-- Worker liveness heartbeats
CREATE TABLE IF NOT EXISTS km_workers (
	name text PRIMARY KEY,
	last_seen timestamptz NOT NULL,
	version text NOT NULL DEFAULT '',
	detail jsonb NOT NULL DEFAULT '{}'
);
`;

// Current 9-tier pyramid (the zoom->LOD source map; resolvePrunedTier reads it);
// the pruner will own this seed once it exists — until then the webservice seeds
// it so the settings UI has rows to edit. lod_level 0 = coarsest.
const TIER_SEED: [number, number, number, number][] = [
	// [lod_level, distance_m, time_min, min_zoom]
	[0, 8192, 2048, 0],
	[1, 1024, 512, 5],
	[2, 512, 256, 9],
	[3, 256, 128, 10],
	[4, 128, 64, 11],
	[5, 64, 64, 12],
	[6, 32, 64, 14],
	[7, 16, 64, 18],
	[8, 8, 64, 19]
];

async function seedTiers(pool: pg.Pool): Promise<void> {
	const r = await pool.query('SELECT count(*)::int AS n FROM km_tiers');
	if (r.rows[0].n > 0) return;
	for (const [lod, d, t, z] of TIER_SEED) {
		await pool.query(
			'INSERT INTO km_tiers (lod_level, distance_m, time_min, min_zoom) VALUES ($1,$2,$3,$4)',
			[lod, d, t, z]
		);
	}
	logger.info('kalamapsDb: seeded km_tiers with the 9-tier pyramid');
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
		// reserved, Traccar JDBC holds ~20), not RAM (30 × 128 MB work_mem ≈ 3.8 GB
		// of total memory) and not directly cores — geometry-bound heavy tiles are
		// CPU-bound past ~12 anyway; the headroom keeps light/empty tiles from
		// queuing behind them.
		max: 30,
		idleTimeoutMillis: dbConfig.idleTimeoutMillis,
		statement_timeout: dbConfig.statement_timeout
	});
	await pool.query(SCHEMA_SQL);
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

export async function kmQuery<R extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params?: unknown[]
): Promise<pg.QueryResult<R>> {
	const pool = await getAppPool();
	return pool.query<R>(text, params);
}

interface KmTier {
	lod_level: number;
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
			'SELECT lod_level, min_zoom, distance_m FROM km_tiers ORDER BY lod_level'
		);
		tierCache = r.rows;
	}
	return tierCache;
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
		if (t.min_zoom <= z && (!match || t.lod_level > match.lod_level)) {
			match = t;
		}
	}
	if (!match) {
		// No tier qualifies (zoom below the coarsest min_zoom) — use the coarsest.
		match = tiers[0];
	}
	const factor = densityFactor && densityFactor > 0 ? densityFactor : 1;
	return { level: match.lod_level, tolerance: Math.max(1, match.distance_m * factor) };
}

/**
 * Like kmQuery but raises the statement timeout to 30 s for this one query
 * (SET LOCAL inside a transaction, auto-reverts on commit). For heavy reads
 * that can exceed the 5 s pool default — e.g. MVT generation over a dense or
 * cold tile. Mirrors the legacy MVT path on the traccar pool.
 */
export async function kmQueryLong<R extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params?: unknown[]
): Promise<pg.QueryResult<R>> {
	const pool = await getAppPool();
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		await client.query("SET LOCAL statement_timeout = '30s'");
		// work_mem is no longer bumped per-query. It's a role-level default
		// (ALTER ROLE kalamaps_user SET work_mem='128MB'), so the dense snap-to-grid
		// dedup sort inherits a budget large enough not to spill — and so does every
		// other read path, instead of whack-a-mole SET LOCAL per slow query. The
		// pool caps concurrency at 30, so the allocation is bounded.
		const r = await client.query<R>(text, params);
		await client.query('COMMIT');
		return r;
	} catch (e) {
		await client.query('ROLLBACK').catch(() => {});
		throw e;
	} finally {
		client.release();
	}
}
