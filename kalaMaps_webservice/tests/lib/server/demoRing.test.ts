import { describe, expect, it } from 'vitest';
import { demoRing, PEOPLE_RING, TAXI_RING } from '$lib/server/demoRing';

// km_pruned is the archive of real installations: only these devices' rows may move.
describe('whose rows turn in a ring', () => {
	it.each([
		['demo:taxi1', TAXI_RING],
		['demo:taxi2', TAXI_RING],
		['demo-taxi1-20260105', TAXI_RING],
		['demo-taxi2-20260105', TAXI_RING],
		['demo-early-20260105', PEOPLE_RING],
		['demo-office40-20260105', PEOPLE_RING],
		['demo-apprentice-20260105', PEOPLE_RING],
		['demo-retired-20260105', PEOPLE_RING]
	])('%s pushed here', (uid, ring) => {
		expect(demoRing(uid, 'osmand')).toBe(ring);
		expect(demoRing(uid, 'traccar')).toBeNull();
		expect(demoRing(uid, 'import')).toBeNull();
	});

	it.each([
		'demo-phone',
		'demo:other',
		'demo:early',
		'demo:taxi3',
		'demo:taxi1 ',
		' demo:taxi1',
		'Demo:taxi1',
		'demo-taxi1',
		'demo-taxi1-2026010',
		'demo-taxi1-202601051',
		'demo-taxi3-20260105',
		'demo-early-20260105-2',
		'my-demo-early-20260105',
		'phone',
		''
	])('never %j', (uid) => {
		expect(demoRing(uid, 'osmand')).toBeNull();
	});
});
