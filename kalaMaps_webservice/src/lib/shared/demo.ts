/**
 * The demo data of an empty KalaMaps: four simulated people as devices for imported tracks
 * (source 'import') and two taxis as phones (source 'osmand'), for they go on sending
 * (server/demoTaxi.ts). All are known by their identifier. The people's keys name the files
 * in demo/people; keys, names, the taxis' shifts and their loop's length are those of demo/demo_people.py
 * (tests/test_demo_people.py).
 */
export const DEMO_PEOPLE = [
	{ key: 'early', name: 'Early shift' },
	{ key: 'office40', name: 'Office' },
	{ key: 'apprentice', name: 'Apprentice' },
	{ key: 'retired', name: 'Retired' }
] as const;

/** Both drive the loop of demo/people/taxi.csv.gz, shiftS later than the time since the
 *  epoch says (demo_people.py on the shift). */
export const DEMO_TAXIS = [
	{ key: 'taxi1', name: 'Taxi 1', shiftS: 0 },
	{ key: 'taxi2', name: 'Taxi 2', shiftS: 11315 }
] as const;

export const DEMO_LOOP_MS = 39_752_520;

/** [[west, south], [east, north]] of their homes and works (tests/test_demo_people.py). */
export const DEMO_BOUNDS: [[number, number], [number, number]] = [
	[8.75118, 47.51092],
	[8.90946, 47.58651]
];

export const demoDeviceId = (key: string): string => `demo:${key}`;

export const isDemoId = (uniqueId: string | null | undefined): boolean =>
	[...DEMO_PEOPLE, ...DEMO_TAXIS].some((d) => demoDeviceId(d.key) === uniqueId);

export interface DemoState {
	/** Demo devices there are. */
	devices: number;
	/** Their history is being written. */
	loading: boolean;
	/** How far, in percent. */
	pct: number;
	failed: boolean;
}
