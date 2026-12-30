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
		id: 'device-attributes',
		since: '2026-12-30',
		what: 'km_devices without attributes, or with category, model, phone, contact, note, edited as columns → attributes jsonb holding what those said, the columns dropped',
		removeWhen: REMOVE_WHEN,
		runs: 'before-schema',
		// Reads the catalogue first: with nothing to do it takes no lock on the table. One DO
		// block, so it moves everything or nothing; some of the six may be missing.
		sql: `DO $$
DECLARE
	present text[];
	c text;
BEGIN
	IF to_regclass('km_devices') IS NULL THEN RETURN; END IF;
	SELECT coalesce(array_agg(attname::text), '{}') INTO present FROM pg_attribute
	 WHERE attrelid = to_regclass('km_devices') AND NOT attisdropped
	   AND attname IN ('attributes', 'category', 'model', 'phone', 'contact', 'note', 'edited');
	IF NOT 'attributes' = ANY(present) THEN
		ALTER TABLE km_devices ADD COLUMN attributes jsonb NOT NULL DEFAULT '{}'::jsonb;
	END IF;
	FOREACH c IN ARRAY array_remove(present, 'attributes') LOOP
		IF c = 'edited' THEN
			EXECUTE 'UPDATE km_devices SET attributes = attributes || jsonb_build_object(''edited'', to_jsonb(edited))
			          WHERE cardinality(edited) > 0';
		ELSE
			EXECUTE format('UPDATE km_devices SET attributes = attributes || jsonb_build_object(%L, %I)
			          WHERE %I <> ''''', c, c, c);
		END IF;
		EXECUTE format('ALTER TABLE km_devices DROP COLUMN %I', c);
	END LOOP;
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
