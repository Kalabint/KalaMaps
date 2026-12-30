import { describe, it, expect } from 'vitest';
import { MIGRATIONS, migrationsSql } from '$lib/server/storage/migrations';

describe('migrations', () => {
	it('has unique ids and the full set of known steps', () => {
		const ids = MIGRATIONS.map((m) => m.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids).toEqual([
			'users-prefs',
			'share-token-visits',
			'share-token-revoked',
			'deleted-devices-purged',
			'share-token-server',
			'share-token-places',
			'share-token-maker',
			'device-attributes',
			'user-places-rename'
		]);
	});

	it('documents every step', () => {
		for (const m of MIGRATIONS) {
			expect(m.since, m.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(m.what.length, m.id).toBeGreaterThan(0);
			expect(m.removeWhen.length, m.id).toBeGreaterThan(0);
		}
	});

	it('guards every step: a missing table and an already-migrated column do nothing', () => {
		for (const m of MIGRATIONS) {
			expect(m.sql, m.id).toContain('to_regclass(');
			expect(m.sql, m.id).toMatch('pg_attribute');
		}
	});

	it('puts every step into the phase it names', () => {
		for (const m of MIGRATIONS) expect(migrationsSql(m.runs), m.id).toContain(m.sql);
	});
});
