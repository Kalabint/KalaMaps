/**
 * The demo data of an empty KalaMaps: four made-up people as devices for imported tracks
 * (source 'import'), known by their identifier. Their keys name the files in demo/people;
 * keys and names are those of demo/demo_people.py (tests/test_demo_people.py).
 */
export const DEMO_PEOPLE = [
	{ key: 'early', name: 'Early shift' },
	{ key: 'office40', name: 'Office' },
	{ key: 'apprentice', name: 'Apprentice' },
	{ key: 'retired', name: 'Retired' }
] as const;

/** The loader takes one file at a time, the shortest first: something is on the map sooner. */
export const DEMO_LOAD_ORDER: (typeof DEMO_PEOPLE)[number]['key'][] = [
	'retired',
	'apprentice',
	'office40',
	'early'
];

/** [[west, south], [east, north]] of their homes and works (tests/test_demo_people.py). */
export const DEMO_BOUNDS: [[number, number], [number, number]] = [
	[8.75118, 47.51092],
	[8.90946, 47.58651]
];

export const demoDeviceId = (key: string): string => `demo:${key}`;

export const isDemoId = (uniqueId: string | null | undefined): boolean =>
	DEMO_PEOPLE.some((p) => demoDeviceId(p.key) === uniqueId);

export interface DemoState {
	/** Demo devices there are. */
	devices: number;
	/** Those whose history is all in, speed statistics on. */
	ready: number;
	/** A file or the archive is still being worked on. */
	loading: boolean;
	failed: boolean;
}
