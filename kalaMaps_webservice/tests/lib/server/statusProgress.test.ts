import { describe, it, expect, vi } from 'vitest';

// deviceProgress is pure; the DB edge is mocked only so the module loads.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { deviceProgress } from '$lib/server/status';

const H = 3600;
const DAY = 86400;
const FLOOR = 1_700_000_000;
const TARGET = FLOOR + 30 * DAY; // km_devices.last_fixtime = Traccar's lastUpdate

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
		const d = deviceProgress(row({ loader_front: TARGET - 120 }));
		expect(d.loaderDone).toBe(true);
		expect(d.loadedFrac).toBe(1);
		const behind = deviceProgress(row({ loader_front: TARGET - 3 * H }));
		expect(behind.loaderDone).toBe(false);
	});

	it('counts a device as pruned when its last contact is later than its last fix', () => {
		// last fix 14 h before lastUpdate, the pruner has processed it, nothing newer cached
		const seen = TARGET - 14 * H;
		const d = deviceProgress(row({ pruner_front: seen, pruner_seen: seen }));
		expect(d.prunerDone).toBe(true);
		expect(d.prunedFrac).toBe(1);
		expect(d.prunedTo).toBe(new Date(seen * 1000).toISOString());
	});

	it('stays open while a clean or undespiked row is past the pruner front', () => {
		const seen = TARGET - 14 * H;
		const d = deviceProgress(row({ pruner_front: seen, pruner_seen: seen, unpruned: true }));
		expect(d.prunerDone).toBe(false);
		expect(d.prunedFrac).toBeLessThan(1);
	});

	it('stays open while the loader is not done, whatever the cache holds', () => {
		const seen = TARGET - 14 * H;
		const d = deviceProgress(
			row({ loader_front: TARGET - DAY, pruner_front: seen, pruner_seen: seen })
		);
		expect(d.loaderDone).toBe(false);
		expect(d.prunerDone).toBe(false);
	});

	it('keeps a live device green while the pruner holds back its last minutes', () => {
		const seen = TARGET - 300;
		const d = deviceProgress(row({ pruner_front: seen, pruner_seen: seen, unpruned: true }));
		expect(d.prunerDone).toBe(true);
	});
});

describe('deviceProgress: statistics', () => {
	it('measures the backlog against the newest pruned bead, not lastUpdate', () => {
		// lastUpdate is 14 h past the last fix; the ingest is 60 s behind its source
		const newest = TARGET - 14 * H;
		const fresh = deviceProgress(row({ pruned_newest: newest, h3_oldest_pending: newest - 60 }));
		expect(fresh.h3).toBe('fresh');
		const behind = deviceProgress(
			row({ pruned_newest: newest, h3_oldest_pending: newest - 3600 })
		);
		expect(behind.h3).toBe('behind');
	});

	it('is off for a device without h3', () => {
		expect(deviceProgress(row({ h3_enabled: false })).h3).toBe('off');
	});
});
