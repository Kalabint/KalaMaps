/**
 * The demo data of an empty KalaMaps: four simulated people as devices for imported tracks
 * (source 'import') and a taxi as a phone (source 'osmand'), for it goes on sending
 * (server/demoTaxi.ts). All are known by their identifier. Their keys name the files in
 * demo/people; keys and names are those of demo/demo_people.py (tests/test_demo_people.py).
 */
export const DEMO_PEOPLE = [
	{ key: 'early', name: 'Early shift' },
	{ key: 'office40', name: 'Office' },
	{ key: 'apprentice', name: 'Apprentice' },
	{ key: 'retired', name: 'Retired' }
] as const;

export const DEMO_TAXI = { key: 'taxi', name: 'Taxi' } as const;

/** [[west, south], [east, north]] of their homes and works (tests/test_demo_people.py). */
export const DEMO_BOUNDS: [[number, number], [number, number]] = [
	[8.75118, 47.51092],
	[8.90946, 47.58651]
];

export const demoDeviceId = (key: string): string => `demo:${key}`;

export const isDemoId = (uniqueId: string | null | undefined): boolean =>
	[...DEMO_PEOPLE, DEMO_TAXI].some((d) => demoDeviceId(d.key) === uniqueId);

export interface DemoState {
	/** Demo devices there are. */
	devices: number;
	/** Their history is being written. */
	loading: boolean;
	/** How far, in percent. */
	pct: number;
	failed: boolean;
}
