import { describe, it, expect, vi } from 'vitest';

// deviceProgress is pure; the DB edge is mocked only so the module loads.
const kmQuery = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery }));

import { deviceProgress, fupostaDataLag, phoneHealth, retentionCutoff, backfillProgress } from '$lib/server/status';
import type { StageLags } from '$lib/utils/stageLag';

const H = 3600;
const DAY = 86400;
const FLOOR = 1_700_000_000;
const TARGET = FLOOR + 30 * DAY; // km_devices.last_fixtime = Traccar's lastUpdate

// What the services report by default (stageLag): a 10 min device poll and a loader run every
// 60 s; the pruner's 300 s hold-back and a run every 60 s; an ingestor run every 60 s.
const LAGS: StageLags = { loaderS: 600 + 2 * 60, prunerS: 300 + 2 * 60, h3S: 2 * 60 };
const UNREPORTED: StageLags = { loaderS: null, prunerS: null, h3S: null };
const progress = (o: Record<string, unknown>, lags = LAGS) => deviceProgress(row(o), lags);

/** A now-window device, loaded through the target, h3 on. */
const row = (o: Record<string, unknown>) => ({
	server_id: 's',
	device_id: 59,
	name: 'd',
	disabled: false,
	coverage_window: '30 days',
	h3_enabled: true,
	target: TARGET,
	earliest: FLOOR,
	window_floor: FLOOR,
	loader_front: TARGET,
	pruner_front: null,
	pruner_seen: null,
	unpruned: false,
	pruned_newest: null,
	h3_oldest_pending: null,
	...o
});

describe('deviceProgress: pruned', () => {
	it('counts a live device a few minutes behind its last contact as loaded', () => {
		const d = progress({ loader_front: TARGET - 120 });
		expect(d.loaderDone).toBe(true);
		expect(d.loadedFrac).toBe(1);
		const behind = progress({ loader_front: TARGET - 3 * H });
		expect(behind.loaderDone).toBe(false);
	});

	it('judges by the limits the services report, and strictly without them', () => {
		expect(progress({ loader_front: TARGET - 700 }).loaderDone).toBe(true);
		expect(progress({ loader_front: TARGET - 800 }).loaderDone).toBe(false);
		expect(progress({ loader_front: TARGET - 120 }, UNREPORTED).loaderDone).toBe(false);
	});

	it('counts a device as pruned when its last contact is later than its last fix', () => {
		// last fix 14 h before lastUpdate, the pruner has processed it, nothing newer cached
		const seen = TARGET - 14 * H;
		const d = progress({ pruner_front: seen, pruner_seen: seen });
		expect(d.prunerDone).toBe(true);
		expect(d.prunedFrac).toBe(1);
		expect(d.prunedTo).toBe(new Date(seen * 1000).toISOString());
	});

	it('stays open while a clean or undespiked row is past the pruner front', () => {
		const seen = TARGET - 14 * H;
		const d = progress({ pruner_front: seen, pruner_seen: seen, unpruned: true });
		expect(d.prunerDone).toBe(false);
		expect(d.prunedFrac).toBeLessThan(1);
	});

	it('stays open while the loader is not done, whatever the cache holds', () => {
		const seen = TARGET - 14 * H;
		const d = progress(
			{ loader_front: TARGET - DAY, pruner_front: seen, pruner_seen: seen }
		);
		expect(d.loaderDone).toBe(false);
		expect(d.prunerDone).toBe(false);
	});

	it('keeps a live device green while the pruner holds back its last minutes', () => {
		const seen = TARGET - 300;
		const d = progress({ pruner_front: seen, pruner_seen: seen, unpruned: true });
		expect(d.prunerDone).toBe(true);
		expect(
			progress({ pruner_front: seen, pruner_seen: seen, unpruned: true }, UNREPORTED).prunerDone
		).toBe(false);
	});

	it('judges against what the loader has despiked, which a pushing phone gets late', () => {
		// despike holds 300 s, the pruner 300 s more: 11 min behind the newest fix, both by design
		const seen = TARGET - 660;
		const phone = { pruner_front: seen, pruner_seen: seen, unpruned: true };
		expect(progress({ ...phone, despiked: TARGET - 360 }).prunerDone).toBe(true);
		// the same front with the input at the newest fix is a backlog
		expect(progress({ ...phone, despiked: TARGET - 5 }).prunerDone).toBe(false);
		expect(progress({ ...phone, despiked: TARGET - 60 }).prunerDone).toBe(false);
	});

	it('does not hide a stalled pruner in a long history', () => {
		// two years of history: 0.1 % of it is 17 h, which the old fraction let pass
		const seen = TARGET - 6 * H;
		const d = progress({
			coverage_window: null,
			earliest: TARGET - 730 * DAY,
			pruner_front: seen,
			pruner_seen: seen,
			unpruned: true
		});
		expect(d.prunerDone).toBe(false);
		expect(d.prunedFrac).toBeLessThan(1);
	});
});

describe('deviceProgress: raw positions missing', () => {
	const RAW_MIN = TARGET - 2 * H;

	it('leaves an intact device unchanged', () => {
		const d = progress({ raw_min: FLOOR + 1, pruned_below_raw: false });
		expect(d.loaderDone).toBe(true);
		expect(d.loadedFrac).toBe(1);
	});

	it('is not loaded where the archive reaches below the oldest raw row', () => {
		const d = progress({ raw_min: RAW_MIN, pruned_below_raw: true });
		expect(d.loaderDone).toBe(false);
		expect(d.prunerDone).toBe(false);
		expect(d.loadedFrac).toBeCloseTo((TARGET - RAW_MIN) / (TARGET - FLOOR), 10);
	});

	it('applies to a whole-history device, measured from raw_min', () => {
		const d = progress({
			coverage_window: null,
			earliest: TARGET - 730 * DAY,
			raw_min: TARGET - 20 * 60,
			pruned_below_raw: true
		});
		expect(d.loaderDone).toBe(false);
		expect(d.loadedFrac).toBeCloseTo((20 * 60) / (730 * DAY), 10);
	});

	it('leaves a pushed device as it was', () => {
		const d = progress({
			source: 'osmand',
			loader_front: null,
			coverage_window: null,
			push_earliest: FLOOR,
			pruner_seen: TARGET,
			raw_min: null,
			pruned_below_raw: false
		});
		expect([d.loaderDone, d.loadedFrac]).toEqual([true, 1]);
	});
});

describe('deviceProgress: parked device and the pruner front', () => {
	it('is pruned when processed to its front, however old its newest kept row', () => {
		// parked 3 h: the newest kept row is old, the pruner has seen every fix
		const seen = TARGET - 3 * H;
		const d = progress({ pruner_front: seen - 2 * H, pruner_seen: seen, unpruned: false });
		expect(d.prunerDone).toBe(true);
	});

	it('is behind when the processed front lags with fixes waiting', () => {
		const d = progress({ pruner_front: TARGET - 3 * H, pruner_seen: TARGET - 3 * H, unpruned: true });
		expect(d.prunerDone).toBe(false);
	});
});

describe('deviceProgress: pushed devices', () => {
	const pushed = {
		source: 'osmand',
		loader_front: null,
		earliest: null,
		coverage_window: null,
		window_floor: null,
		push_earliest: FLOOR
	};

	it('reads 100% / 100% and done when the pruner has seen the newest fix', () => {
		const d = progress({ ...pushed, pruner_seen: TARGET });
		expect(d.hasData).toBe(true);
		expect([d.loadedFrac, d.prunedFrac]).toEqual([1, 1]);
		expect([d.loaderDone, d.prunerDone]).toEqual([true, true]);
	});

	it('is loaded but not fully pruned while positions are past the pruner', () => {
		const d = progress({
			...pushed,
			pruner_seen: FLOOR + 10 * DAY,
			unpruned: true
		});
		expect(d.loadedFrac).toBe(1);
		expect(d.prunedFrac).toBeGreaterThan(0);
		expect(d.prunedFrac).toBeLessThan(1);
		expect(d.prunerDone).toBe(false);
	});

	it('takes the floor of a whole-history unit from its oldest fix', () => {
		const d = progress({ ...pushed, pruner_seen: TARGET });
		expect(d.earliest).toBe(new Date(FLOOR * 1000).toISOString());
		expect(progress({ ...pushed, push_earliest: null }).hasData).toBe(false);
	});

	it('keeps window_floor for a windowed unit', () => {
		const d = progress({ ...pushed, coverage_window: '30 days', window_floor: FLOOR + DAY });
		expect(d.earliest).toBe(new Date((FLOOR + DAY) * 1000).toISOString());
	});

	it('leaves a Traccar device without loader state at 0% loaded', () => {
		const d = progress({ source: 'traccar', loader_front: null });
		expect(d.loadedFrac).toBe(0);
		expect(d.loaderDone).toBe(false);
	});
});

describe('deviceProgress: statistics', () => {
	it('measures the backlog against the newest pruned bead, not lastUpdate', () => {
		// lastUpdate is 14 h past the last fix; the ingest is 60 s behind its source
		const newest = TARGET - 14 * H;
		const fresh = progress({ pruned_newest: newest, h3_oldest_pending: newest - 60 });
		expect(fresh.h3).toBe('fresh');
		const behind = progress(
			{ pruned_newest: newest, h3_oldest_pending: newest - 3600 }
		);
		expect(behind.h3).toBe('behind');
	});

	it('widens with the run interval of the ingestor', () => {
		const newest = TARGET - 14 * H;
		const slow = { loaderS: LAGS.loaderS, prunerS: LAGS.prunerS, h3S: 2 * 3600 };
		expect(
			progress({ pruned_newest: newest, h3_oldest_pending: newest - 3600 }, slow).h3
		).toBe('fresh');
	});

	it('is off for a device without h3', () => {
		expect(progress({ h3_enabled: false }).h3).toBe('off');
	});
});

describe('phoneHealth', () => {
	it('maps the counts and reads only OsmAnd devices in one query', async () => {
		kmQuery.mockResolvedValueOnce({ rows: [{ enabled: '3', pending: '2' }] });
		expect(await phoneHealth()).toEqual({ enabled: 3, pending: 2 });
		expect(kmQuery).toHaveBeenCalledTimes(1);
		const sql = String(kmQuery.mock.calls[0][0]);
		expect(sql).toContain("source = 'osmand'");
		expect(sql).toContain('disabled AND last_fixtime IS NULL');
	});
});

describe('fupostaDataLag: health', () => {
	const q = (h3_front: string | null, target: string | null, n: string) =>
		kmQuery.mockResolvedValueOnce({ rows: [{ h3_front, target, n }] });

	it('is idle when no device has Statistics on', async () => {
		q(null, null, '0');
		expect((await fupostaDataLag(120)).health).toBe('idle');
	});
	it('is behind when devices are on but the ingestor has produced nothing', async () => {
		q(null, '1000', '2');
		expect((await fupostaDataLag(120)).health).toBe('behind');
	});
	it('is fresh within the limit and behind past it', async () => {
		q('900', '1000', '1');
		expect((await fupostaDataLag(120)).health).toBe('fresh');
		q('800', '1000', '1');
		expect((await fupostaDataLag(120)).health).toBe('behind');
	});
	it('leaves health undefined when the query throws', async () => {
		kmQuery.mockRejectedValueOnce(new Error('down'));
		expect((await fupostaDataLag(120)).health).toBeUndefined();
	});
});

describe('loader retention and the missing-raw probe', () => {
	const NOW = Date.UTC(2026, 11, 12);

	it('lifts the probe floor to the cutoff the loader reports, none while the cap is off', () => {
		expect(retentionCutoff(365, NOW)).toBe('2025-12-12T00:00:00.000');
		expect(retentionCutoff('30', NOW)).toBe('2026-11-12T00:00:00.000');
		expect(retentionCutoff(null, NOW)).toBeNull();
		expect(retentionCutoff(undefined, NOW)).toBeNull();
		expect(retentionCutoff(0, NOW)).toBeNull();
	});

	it('passes the cutoff to the probe query, and null with retention off', async () => {
		const run = async (retention_days: unknown) => {
			kmQuery.mockReset();
			kmQuery
				.mockResolvedValueOnce({
					rows: [{ name: 'loader', detail: { tick_s: 60, retention_days } }]
				})
				.mockResolvedValueOnce({ rows: [] });
			await backfillProgress();
			return kmQuery.mock.calls[1];
		};
		const on = await run(365);
		expect(String(on[0])).toContain('g.fixtime >= greatest($2::timestamp');
		expect(String(on[0])).toContain('a.fixtime >= coalesce(greatest($2::timestamp');
		expect(on[1][1]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+$/);
		expect((await run(null))[1][1]).toBeNull();
	});
});

describe('deviceProgress: pruned never above loaded', () => {
	it('caps the pruned fraction at the loaded one while raw is missing', () => {
		const d = progress({ raw_min: TARGET - 2 * H, pruned_below_raw: true, pruner_front: TARGET - 60 });
		expect(d.loaderDone).toBe(false);
		expect(d.prunedFrac).toBeLessThanOrEqual(d.loadedFrac);
		expect(d.prunedFrac).toBeGreaterThan(0);
	});
});
