/** The drive settings as the rules in force, their ranges and what is kept under them. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));

import { loadDriveRules } from '$lib/server/driveRules';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getSettingSchema, validateSettingValue } from '$lib/server/config/keys';
import { versionOf } from '$lib/server/storage/keptDays';
import { DEFAULT_DRIVE_RULES, TRIP_GAP_S } from '$lib/shared/trips';

const stored = (values: Record<string, unknown>) =>
	vi.mocked(kmQuery).mockResolvedValue({
		rows: Object.entries(values).map(([key, value]) => ({ key, value }))
	} as never);

describe('loadDriveRules', () => {
	beforeEach(() => {
		vi.mocked(kmQuery).mockReset();
	});

	it('reads minutes as seconds and fills what is unset', async () => {
		stored({ 'webservice.trip_gap_min': 5, 'webservice.min_trip_m': 500 });
		expect(await loadDriveRules(true)).toEqual({ tripGapS: 300, minTripM: 500, stopS: 300 });
		expect(TRIP_GAP_S).toBe(300);
	});

	it('takes a value outside its range as unset', async () => {
		stored({ 'webservice.trip_gap_min': 0, 'webservice.min_trip_m': 'far' });
		expect(await loadDriveRules(true)).toEqual(DEFAULT_DRIVE_RULES);
	});

	it('asks the database again only after a write or a while', async () => {
		stored({});
		await loadDriveRules(true);
		await loadDriveRules();
		expect(kmQuery).toHaveBeenCalledTimes(1);
		stored({ 'webservice.stop_min': 2 });
		expect((await loadDriveRules(true)).stopS).toBe(120);
	});

	it('keeps the rules it has when the database does not answer', async () => {
		stored({ 'webservice.trip_gap_min': 30 });
		await loadDriveRules(true);
		vi.mocked(kmQuery).mockRejectedValue(new Error('down'));
		expect((await loadDriveRules(true)).tripGapS).toBe(1800);
	});
});

describe('versionOf', () => {
	it('changes with each rule, so kept drives are made anew', () => {
		const versions = [
			DEFAULT_DRIVE_RULES,
			{ ...DEFAULT_DRIVE_RULES, tripGapS: 300 },
			{ ...DEFAULT_DRIVE_RULES, minTripM: 300 },
			{ ...DEFAULT_DRIVE_RULES, stopS: 120 }
		].map(versionOf);
		expect(new Set(versions).size).toBe(4);
		expect(versionOf({ ...DEFAULT_DRIVE_RULES })).toBe(versions[0]);
	});
});

describe('the rules as settings', () => {
	it.each([
		'loader.jump_kmh',
		'loader.slow_excursion_kmh',
		'loader.drift_reach_m',
		'loader.departure_edge_kmh',
		'loader.speed_share_pct',
		'webservice.trip_gap_min',
		'webservice.min_trip_m',
		'webservice.stop_min'
	])('%s takes its default and nothing that switches the rule off', (key) => {
		const schema = getSettingSchema(key)!;
		expect(validateSettingValue(schema, schema.default)).toBeNull();
		expect(validateSettingValue(schema, 0)).not.toBeNull();
		expect(validateSettingValue(schema, 1e9)).not.toBeNull();
		expect(schema.unit).toBeTruthy();
	});
});
