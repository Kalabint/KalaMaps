import pg from 'pg';
import { env } from '$env/dynamic/private';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';
import { hashPassword } from '$lib/server/auth/password';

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

CREATE TABLE IF NOT EXISTS km_devices_meta (
	device_id bigint PRIMARY KEY,
	name text NOT NULL,
	disabled boolean NOT NULL DEFAULT false,
	source text NOT NULL DEFAULT 'traccar',
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS km_device_access (
	user_id bigint NOT NULL REFERENCES km_users(id) ON DELETE CASCADE,
	device_id bigint NOT NULL REFERENCES km_devices_meta(device_id) ON DELETE CASCADE,
	PRIMARY KEY (user_id, device_id)
);
`;

function quoteIdent(name: string): string {
	return '"' + name.replace(/"/g, '""') + '"';
}

async function ensureDatabaseExists(): Promise<void> {
	const admin = new pg.Client({
		host: dbConfig.host,
		port: dbConfig.port,
		user: dbConfig.user,
		password: dbConfig.password,
		database: dbConfig.database
	});
	await admin.connect();
	try {
		const r = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [APP_DB_NAME]);
		if (r.rowCount === 0) {
			logger.info(`appDb: creating database ${APP_DB_NAME}`);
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
	logger.info(`appDb: seeded initial admin user "${username}"`);
}

async function bootstrap(): Promise<pg.Pool> {
	await ensureDatabaseExists();
	const pool = new pg.Pool({
		host: dbConfig.host,
		port: dbConfig.port,
		user: dbConfig.user,
		password: dbConfig.password,
		database: APP_DB_NAME,
		max: 5,
		idleTimeoutMillis: dbConfig.idleTimeoutMillis,
		statement_timeout: dbConfig.statement_timeout
	});
	await pool.query(SCHEMA_SQL);
	await seedAdmin(pool);
	logger.info(`appDb: ready (${APP_DB_NAME})`);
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

export async function appQuery<R extends pg.QueryResultRow = pg.QueryResultRow>(
	text: string,
	params?: unknown[]
): Promise<pg.QueryResult<R>> {
	const pool = await getAppPool();
	return pool.query<R>(text, params);
}
