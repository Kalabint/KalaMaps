/**
 * Database migrations of kalamaps_db: every step that brings a database of an
 * older shape to the one SCHEMA_SQL (kalamapsDb.ts) describes. SCHEMA_SQL holds
 * only the current shape; the history lives here, so it can be deleted here.
 *
 * Delete rule, the same for every step: remove it once every deployment has
 * started once on a build that contains the step, and no backup older than that
 * build is still to be restored. Steps are deleted, never edited: a changed step
 * would not run again on a database that already passed it.
 *
 * Order: `before-schema` steps run first. On an old database the schema's
 * CREATE TABLE IF NOT EXISTS is a no-op, so whatever the schema's indexes and
 * constraints reference must exist beforehand; on an empty database there is no
 * table yet, so each step guards on to_regclass and does nothing. A step that
 * needs a table the schema creates (a backfill reading km_connections) is
 * `after-schema`.
 */

export type MigrationPhase = 'before-schema' | 'after-schema';

export interface MigrationStep {
	/** short stable slug */
	id: string;
	/** date the step was introduced (YYYY-MM-DD) */
	since: string;
	/** one line: from → to */
	what: string;
	/** the single delete rule, see the file header */
	removeWhen: string;
	runs: MigrationPhase;
	sql: string;
}

const REMOVE_WHEN =
	'every deployment has started once on a build that contains this step, and no backup older than that build is still to be restored';

/**
 * Columns added only when missing: an ADD COLUMN, even IF NOT EXISTS, takes an
 * ACCESS EXCLUSIVE lock and queues every reader of the table behind it while it
 * waits. Does nothing while the table does not exist (empty database).
 */
function addColumnsIfMissing(table: string, columns: [name: string, definition: string][]): string {
	const list = columns
		.map(([name, def]) => `['${table}', '${name}', '${def.replace(/'/g, "''")}']`)
		.join(',\n\t\t');
	return `DO $$
DECLARE c text[];
BEGIN
	IF to_regclass('${table}') IS NULL THEN RETURN; END IF;
	FOREACH c SLICE 1 IN ARRAY ARRAY[
		${list}] LOOP
		IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c[1]::regclass
		                  AND attname = c[2] AND NOT attisdropped) THEN
			EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', c[1], c[2], c[3]);
		END IF;
	END LOOP;
END $$;`;
}

export const MIGRATIONS: MigrationStep[] = [
	{
		id: 'users-prefs',
		since: '2026-07-28',
		what: 'km_users without prefs → prefs jsonb NOT NULL DEFAULT {}',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_users', [['prefs', "jsonb NOT NULL DEFAULT '{}'::jsonb"]])
	},
	{
		id: 'share-token-visits',
		since: '2026-07-12',
		what: 'km_share_tokens without token, visit_count, last_visit_at → the three columns (a table older than them, on already-bootstrapped dev databases)',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_share_tokens', [
			['token', "text NOT NULL DEFAULT ''"],
			['visit_count', 'integer NOT NULL DEFAULT 0'],
			['last_visit_at', 'timestamptz']
		])
	},
	{
		id: 'share-token-eternal',
		since: '2026-07-12',
		what: 'km_share_tokens.expires_at NOT NULL → nullable (NULL = never expires); fires only while the column is still NOT NULL',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: `DO $$
BEGIN
	IF to_regclass('km_share_tokens') IS NOT NULL AND EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_name = 'km_share_tokens'
		  AND column_name = 'expires_at' AND is_nullable = 'NO'
	) THEN
		ALTER TABLE km_share_tokens ALTER COLUMN expires_at DROP NOT NULL;
	END IF;
END $$;`
	},
	{
		id: 'share-token-revoked',
		since: '2026-07-12',
		what: 'km_share_tokens without revoked_at → revoked_at timestamptz (soft-delete revoke)',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_share_tokens', [['revoked_at', 'timestamptz']])
	},
	{
		id: 'deleted-devices-purged',
		since: '2026-12-15',
		what: 'km_deleted_devices without purged_at → purged_at timestamptz (a table created before the column existed)',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_deleted_devices', [['purged_at', 'timestamptz']])
	},
	{
		id: 'share-token-server',
		since: '2026-12-02',
		what: 'km_share_tokens without server_id (2026-12-02) and secret_hash (2026-12-10) → both text, nullable',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_share_tokens', [
			['server_id', 'text'],
			// optional per-link secret (scrypt hash); NULL = the link is open to anyone holding it
			['secret_hash', 'text']
		])
	},
	{
		id: 'share-token-places',
		since: '2026-12-27',
		what: 'km_share_tokens without places_user_id → bigint, nullable, referencing km_users',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_share_tokens', [
			['places_user_id', 'bigint REFERENCES km_users(id) ON DELETE SET NULL']
		])
	},
	{
		id: 'share-token-maker',
		since: '2026-12-27',
		what: 'km_share_tokens without created_by and shows → bigint referencing km_users and jsonb, both nullable',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: addColumnsIfMissing('km_share_tokens', [
			['created_by', 'bigint REFERENCES km_users(id) ON DELETE CASCADE'],
			['shows', 'jsonb']
		])
	},
	{
		id: 'share-token-server-backfill',
		since: '2026-12-02',
		what: 'km_share_tokens.server_id NULL → the sole enabled data connection, only while exactly one exists (the only unambiguous case; otherwise the rows stay NULL)',
		removeWhen: REMOVE_WHEN,
		runs: 'after-schema',
		sql: `DO $$
BEGIN
	IF to_regclass('km_share_tokens') IS NULL OR to_regclass('km_connections') IS NULL THEN RETURN; END IF;
	UPDATE km_share_tokens
	   SET server_id = (SELECT c.server_id FROM km_connections c
	                     WHERE c.enabled AND c.service_token IS NOT NULL AND c.service_token <> ''
	                       AND COALESCE(c.internal_base, c.api_url) IS NOT NULL)
	 WHERE server_id IS NULL
	   AND (SELECT count(*) FROM km_connections c
	         WHERE c.enabled AND c.service_token IS NOT NULL AND c.service_token <> ''
	           AND COALESCE(c.internal_base, c.api_url) IS NOT NULL) = 1;
END $$;`
	},
	{
		id: 'user-places-rename',
		since: '2026-12-28',
		what: 'km_places (the named places, told apart by its user_id column) → km_user_places; a km_places of another shape is not ours and stays',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		sql: `DO $$
BEGIN
	IF to_regclass('km_user_places') IS NOT NULL OR NOT EXISTS (
		SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('km_places')
		   AND attname = 'user_id' AND NOT attisdropped) THEN RETURN; END IF;
	ALTER TABLE km_places RENAME TO km_user_places;
	ALTER INDEX IF EXISTS km_places_pkey RENAME TO km_user_places_pkey;
	ALTER INDEX IF EXISTS km_places_user_idx RENAME TO km_user_places_user_idx;
	ALTER SEQUENCE IF EXISTS km_places_id_seq RENAME TO km_user_places_id_seq;
END $$;`
	}
];

/** The SQL of one phase, in list order. */
export function migrationsSql(phase: MigrationPhase): string {
	return MIGRATIONS.filter((m) => m.runs === phase)
		.map((m) => `-- migration ${m.id} (since ${m.since})\n${m.sql}\n`)
		.join('');
}
