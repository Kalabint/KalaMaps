import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';

vi.mock('$app/navigation', () => ({ pushState: vi.fn() }));
vi.mock('$lib/picture/basemap', () => ({ renderBasemap: vi.fn() }));
vi.mock('$lib/picture/places', () => ({ lookupPlaces: vi.fn() }));
vi.mock('$lib/picture/draw', () => ({ drawPicture: vi.fn(), pictureInk: vi.fn() }));
vi.mock('$lib/picture/film', () => ({ pictureFilm: vi.fn(() => () => {}), frameCanvas: vi.fn() }));
vi.mock('$lib/picture/reviewFilm', () => ({ reviewFilm: vi.fn(() => () => {}) }));
vi.mock('$lib/picture/record', async (actual) => ({
	...(await actual<typeof import('$lib/picture/record')>()),
	recordableType: vi.fn(() => null),
	recordVideo: vi.fn()
}));
vi.mock('$lib/utils/tripReplayApi', async () => {
	const { north } = await import('./fixes');
	return { fetchDriveTrack: vi.fn(async () => ({ positions: north(30, 100) })) };
});

import ShareSheet from '$lib/components/ShareSheet.svelte';
// The frame loads it on the first tab; here it is at hand from the start.
import '$lib/components/SharePicture.svelte';
import { loadChoices } from '$lib/picture/choices';
import { drawPicture } from '$lib/picture/draw';
import { reviewFilm } from '$lib/picture/reviewFilm';
import { recordableType, recordVideo } from '$lib/picture/record';
import { lookupPlaces } from '$lib/picture/places';
import { renderBasemap } from '$lib/picture/basemap';
import { writable } from 'svelte/store';
import { openShare, shareTarget, type PictureReview } from '$lib/share/open';
import type { ReviewData } from '$lib/shared/review';
import { pictureFileName } from '$lib/picture/share';

const DRIVE = {
	serverId: 'a1b2',
	deviceId: 30,
	from: Date.parse('2026-11-14T12:00:00'),
	to: Date.parse('2026-11-14T13:00:00')
};
const openDrive = () => {
	const { serverId, deviceId, from, to } = DRIVE;
	openShare({ serverId, deviceId, drive: { from, to } });
};
/** A review whose frames are read from its own ways. */
const framed = (r: Omit<PictureReview, 'frame' | 'view'>): PictureReview => ({
	view: null,
	...r,
	frame: async () => ({ ways: r.ways, starts: r.starts, cell: 120 })
});
const openReview = (r: Omit<PictureReview, 'frame' | 'view'>) => openShare({ ...r, period: framed(r) });
/** What is stored: the Picture tab without map and device name, then `patch`. */
const keep = (patch: object = {}) =>
	localStorage.setItem(
		'km-share-3',
		JSON.stringify({ tab: 'picture', map: false, deviceName: false, ...patch })
	);
const PNG = new Blob(['picture'], { type: 'image/png' });

beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
		this.open = false;
	};
	Element.prototype.animate ??= vi.fn() as never;
});

const saved: string[] = [];
beforeEach(() => {
	saved.length = 0;
	localStorage.clear();
	keep();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => ({
			ok: true,
			json: async () =>
				url === '/api/devices'
					? [
							{ serverId: 'a1b2', id: 3, name: 'Other' },
							{ serverId: 'a1b2', id: 30, name: 'Van / 2' }
						]
					: { stats: null }
		}))
	);
	vi.mocked(lookupPlaces).mockReset().mockResolvedValue(['Zürich-Höngg', 'Bigton']);
	vi.mocked(renderBasemap).mockReset().mockResolvedValue(document.createElement('canvas'));
	vi.mocked(recordableType).mockReturnValue(null);
	vi.mocked(recordVideo).mockReset();
	vi.stubGlobal(
		'Image',
		class {
			decode = () => Promise.reject(new Error('no images here'));
		}
	);
	HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never;
	HTMLCanvasElement.prototype.toBlob = vi.fn((done: BlobCallback) => done(PNG));
	URL.createObjectURL = vi.fn(() => 'blob:picture');
	URL.revokeObjectURL = vi.fn();
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
		this: HTMLAnchorElement
	) {
		saved.push(this.download);
	});
});
afterEach(() => {
	cleanup();
	shareTarget.set(null);
	Reflect.deleteProperty(navigator, 'share');
	Reflect.deleteProperty(navigator, 'canShare');
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function open() {
	const view = render(ShareSheet);
	openDrive();
	const save = await view.findByRole('button', { name: /Save/ });
	await waitFor(() => expect(save).not.toBeDisabled());
	return { ...view, save };
}

function canShare(share: () => Promise<void>) {
	Object.assign(navigator, { share: vi.fn(share), canShare: () => true });
}

describe('SharePicture', () => {
	it('saves under the day, the places and the format', async () => {
		const { save, queryByRole } = await open();
		expect(queryByRole('button', { name: /^share Share$/ })).toBeNull();
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-Zürich-Höngg-Bigton-story.png']);
		expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toMatchObject({ size: PNG.size });
		expect(pictureFileName(DRIVE.from, 'sticker')).toBe('kalamaps-drive-2026-11-14-sticker.png');
	});

	it('shares the file alone where the browser can', async () => {
		canShare(async () => {});
		const { findByRole } = await open();
		await fireEvent.click(await findByRole('button', { name: /share Share/ }));
		const [data] = vi.mocked(navigator.share).mock.calls[0];
		expect(Object.keys(data!)).toEqual(['files']);
		expect(saved).toEqual([]);
	});

	it.each([
		['NotAllowedError', 1],
		['AbortError', 0]
	])('a share that ends in %s saves %i file', async (name, n) => {
		canShare(async () => {
			throw Object.assign(new Error('no'), { name });
		});
		const { findByRole } = await open();
		await fireEvent.click(await findByRole('button', { name: /share Share/ }));
		await Promise.resolve();
		await waitFor(() => expect(saved).toHaveLength(n));
	});

	it('starts with device name, places and map on, coordinates off, and remembers', async () => {
		localStorage.clear();
		const first = {
			format: 'story',
			ground: 'night',
			deviceName: true,
			placeNames: true,
			coordinates: false,
			map: true,
			tab: 'picture',
			times: true,
			speed: true,
			height: true,
			other: true
		};
		expect(loadChoices()).toMatchObject(first);
		localStorage.setItem('km-share-3', '{"tab":"picture"}');
		const { getByRole } = await open();
		await fireEvent.click(getByRole('button', { name: 'Sticker' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Coordinates' }));
		expect(loadChoices()).toMatchObject({ format: 'sticker', coordinates: true });
		localStorage.setItem('km-share-3', '{"format":"poster"');
		expect(loadChoices()).toMatchObject(first);
	});

	const drawn = () => vi.mocked(drawPicture).mock.calls.at(-1)![1];
	const said = () => drawn().captions.flatMap((c) => c.parts);

	it('asks for places at the drawn ends, and names the file', async () => {
		const { getByRole, save } = await open();
		await fireEvent.click(getByRole('checkbox', { name: 'Device name' }));
		await waitFor(() => expect(said()).toContain('Bigton'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual(['Van-2 2026-11-14-Zürich-Höngg-Bigton-story.png']);
		// Another format is the same ends: no second look.
		await fireEvent.click(getByRole('button', { name: 'Square' }));
		expect(lookupPlaces).toHaveBeenCalledTimes(1);
	});

	it('names a review’s usual place by the user’s own name', async () => {
		const place = { id: 1, name: 'Yard', icon: 'place', lat: 47, lon: 8, radiusM: 200 };
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => ({
				ok: true,
				json: async () => (url === '/api/places' ? { places: [place] } : [])
			}))
		);
		
		render(ShareSheet);
		const figures = { distanceM: 0, drives: 1, drivingS: 0, daysDriven: 1 };
		openReview({
			serverId: 'a1b2',
			deviceId: 30,
			review: {
				period: '2026-11-01/2026-11-30',
				from: '2026-11-01',
				to: '2026-11-30',
				today: '2026-12-01',
				running: false,
				figures,
				days: [],
				usualPlace: [8, 47]
			} as unknown as ReviewData,
			ways: [
				[
					[8, 47],
					[8, 47.05],
					[8, 47.1]
				]
			],
			starts: [0],
			all: true
		});
		await waitFor(() => expect(lookupPlaces).toHaveBeenCalled());
		const [asked, , own] = vi.mocked(lookupPlaces).mock.calls[0];
		expect(own).toEqual(['Yard', undefined]);
		// What the map is asked about is a point of the drawn ways.
		expect(asked[0].lat).toBe(47);
	});

	it('records a review as a video, its ways with their starts', async () => {
		vi.mocked(recordableType).mockReturnValue('video/mp4;codecs=avc1');
		vi.mocked(recordVideo).mockResolvedValue(new Blob(['video'], { type: 'video/mp4' }));
		const view = render(ShareSheet);
		const figures = { distanceM: 9000, drives: 1, drivingS: 0, daysDriven: 1 };
		const review = {
			period: '2026-11-01/2026-11-30',
			from: '2026-11-01',
			to: '2026-11-30',
			today: '2026-12-01',
			running: false,
			figures,
			days: [],
			usualPlace: null
		} as unknown as ReviewData;
		const ways: PictureReview['ways'] = [
			[
				[8, 47],
				[8, 47.1]
			]
		];
		const r = framed({ serverId: 'a1b2', deviceId: 30, review, ways, starts: [1], all: true });
		openShare({ ...r, period: r, as: 'video' });
		const save = await view.findByRole('button', { name: /Save/ });
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(vi.mocked(reviewFilm).mock.lastCall![1]).toMatchObject({ ways, starts: [1] });
		await fireEvent.click(save);
		expect(saved.at(-1)).toMatch(/^kalamaps-review-2026-11-.*story\.mp4$/);
	});

	it('keeps picture, choices and video in step with a period picked in the sheet', async () => {
		vi.mocked(recordableType).mockReturnValue('video/mp4;codecs=avc1');
		vi.mocked(recordVideo).mockResolvedValue(new Blob(['video'], { type: 'video/mp4' }));
		const of = (month: string): PictureReview => framed({
			serverId: 'a1b2',
			deviceId: 30,
			review: {
				period: `${month}-01/${month}-28`,
				from: `${month}-01`,
				to: `${month}-28`,
				today: '2026-12-30',
				running: false,
				figures: { distanceM: 9000, drives: 1, drivingS: 0, daysDriven: 1 },
				days: [],
				usualPlace: null
			} as unknown as ReviewData,
			ways: [
				[
					[8, 47],
					[8, 47.1]
				]
			],
			starts: [Date.parse(`${month}-02T12:00:00`) / 1000],
			all: false
		});
		const first = {
			subject: of('2026-11'),
			start: new Date(2026, 10, 1),
			end: new Date(2026, 10, 30),
			current: true,
			failed: false
		};
		const state = writable(first);
		const [setStart, setEnd] = [vi.fn(), vi.fn()];
		const view = render(ShareSheet);
		openShare({
			...first.subject,
			as: 'video',
			period: first.subject,
			pages: { state, setStart, setEnd }
		});
		const save = await view.findByRole('button', { name: /Save/ });
		await waitFor(() => expect(save).not.toBeDisabled());
		// The app's own range selection, presets and all.
		await fireEvent.click(view.getByRole('button', { name: 'Year' }));
		expect(setStart).toHaveBeenCalled();
		expect(setEnd).toHaveBeenCalled();

		state.set({ ...first, start: new Date(2026, 9, 1), current: false });
		await waitFor(() => expect(save).toBeDisabled());
		expect(view.getByRole('status').textContent).toBe('Loading…');
		const recorded = vi.mocked(recordVideo).mock.calls.length;

		state.set({ ...first, subject: of('2026-10'), start: new Date(2026, 9, 1) });
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(vi.mocked(recordVideo).mock.calls.length).toBe(recorded + 1);
		await fireEvent.click(save);
		expect(saved.at(-1)).toMatch(/^kalamaps-review-2026-10-.*story\.mp4$/);
	});

	it('offers the view set by hand, preset, and frames the picture by it', async () => {
		const review = {
			period: '2026-11-01/2026-11-30',
			from: '2026-11-01',
			to: '2026-11-30',
			today: '2026-12-01',
			running: false,
			figures: { distanceM: 9000, drives: 1, drivingS: 0, daysDriven: 1 },
			days: [],
			usualPlace: null
		} as unknown as ReviewData;
		const view: PictureReview['view'] = [
			[7, 46],
			[9, 48]
		];
		const frame = vi.fn(async () => ({
			ways: [] as PictureReview['ways'],
			starts: [] as number[],
			cell: 120
		}));
		const r = {
			...framed({
				serverId: 'a1b2',
				deviceId: 30,
				review,
				ways: [
					[
						[8, 47],
						[8, 47.1]
					]
				],
				starts: [0],
				all: false
			}),
			view,
			frame
		};
		const sheet = render(ShareSheet);
		openShare({ ...r, period: r });
		const area = await sheet.findByRole('button', { name: 'This view' });
		expect(area.getAttribute('aria-pressed')).toBe('true');
		await waitFor(() => expect(frame).toHaveBeenLastCalledWith(view));
		await fireEvent.click(sheet.getByRole('button', { name: 'Everything' }));
		await waitFor(() =>
			expect(frame).toHaveBeenLastCalledWith([
				[8, 47],
				[8, 47.1]
			])
		);
	});

	it('says so and still saves when no place is known', async () => {
		vi.mocked(lookupPlaces).mockResolvedValue(null);
		
		const { getByRole, save } = await open();
		await waitFor(() => expect(getByRole('status').textContent).toBe('No place names found.'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-story.png']);
		const box = getByRole('checkbox', { name: 'Names of my places' });
		await fireEvent.click(box);
		await fireEvent.click(box);
		await waitFor(() => expect(lookupPlaces).toHaveBeenCalledTimes(2));
	});

	it('waits for the map once switched on, and draws it on a sticker too', async () => {
		let answer!: (image: HTMLCanvasElement) => void;
		vi.mocked(renderBasemap).mockReturnValue(new Promise((r) => (answer = r)));
		const { getByRole, save } = await open();
		expect(renderBasemap).not.toHaveBeenCalled();
		await fireEvent.click(getByRole('checkbox', { name: 'Map' }));
		await waitFor(() => expect(getByRole('status').textContent).toBe('Drawing the map…'));
		expect(save).toBeDisabled();
		const image = document.createElement('canvas');
		answer(image);
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(vi.mocked(drawPicture).mock.calls.at(-1)![5]).toBe(image);
		vi.mocked(renderBasemap).mockResolvedValue(image);
		await fireEvent.click(getByRole('button', { name: 'Sticker' }));
		expect(getByRole('checkbox', { name: 'Map' })).toBeChecked();
		expect(getByRole('button', { name: 'Day' })).toBeEnabled();
		await waitFor(() => expect(vi.mocked(drawPicture).mock.calls.at(-1)![5]).toBe(image));
		expect(drawn().bare).toBe(false);
		await fireEvent.click(getByRole('checkbox', { name: 'Map' }));
		await waitFor(() => expect(drawn().bare).toBe(true));
	});

	it('draws the plain ground and says so when there is no map', async () => {
		vi.mocked(renderBasemap).mockResolvedValue(null);
		keep({ map: true });
		const { getByRole, save } = await open();
		await waitFor(() => expect(getByRole('status').textContent).toBe('No map available.'));
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(vi.mocked(drawPicture).mock.calls.at(-1)![5]).toBeNull();
		const box = getByRole('checkbox', { name: 'Map' });
		await fireEvent.click(box);
		await fireEvent.click(box);
		await waitFor(() => expect(renderBasemap).toHaveBeenCalledTimes(2));
	});

	const CLIP = new Blob(['video'], { type: 'video/mp4' });
	const canRecord = () => vi.mocked(recordableType).mockReturnValue('video/mp4;codecs=avc1');
	const signalOf = (i: number) => vi.mocked(recordVideo).mock.calls[i][3];

	it.each([
		['gpx', 'gpx'],
		['kml', 'picture']
	])('reads the kept tab %s as %s', (kept, tab) => {
		keep({ tab: kept });
		expect(loadChoices().tab).toBe(tab);
	});

	const GPX = '<gpx><trk><trkseg><trkpt a></trkpt><trkpt b></trkpt></trkseg></trk></gpx>';
	const asked = () =>
		vi
			.mocked(fetch)
			.mock.calls.map(([url]) => String(url))
			.filter((url) => url.startsWith('/api/drives/export'));
	function exports(ok = true) {
		const other = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (url, init) =>
			String(url).startsWith('/api/drives/export')
				? ({ ok, status: ok ? 200 : 500, text: async () => GPX } as Response)
				: other(url, init)
		);
	}

	it('saves the drive as GPX with what is switched on, and names the device only then', async () => {
		exports();
		keep({ tab: 'gpx', map: true });
		const { getByRole, queryByRole, save } = await open();
		await waitFor(() => expect(getByRole('status').textContent).toBe('2 positions, 1 kB'));
		// the picture's choices are gone, and its map and places are not asked for
		expect(queryByRole('group', { name: 'Format' })).toBeNull();
		expect(queryByRole('checkbox', { name: 'Map' })).toBeNull();
		expect(renderBasemap).not.toHaveBeenCalled();
		expect(lookupPlaces).not.toHaveBeenCalled();
		expect(asked().at(-1)).toContain('device=a1b2%3A30');
		expect(asked().at(-1)).toContain('&times=1&speed=1&height=1&name=0&other=1');
		await fireEvent.click(getByRole('checkbox', { name: 'Other values' }));
		await waitFor(() => expect(asked().at(-1)).toContain('&other=0'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		await fireEvent.click(getByRole('checkbox', { name: 'Height' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Device name' }));
		await waitFor(() => expect(asked().at(-1)).toContain('&height=0&name=1'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual([
			'kalamaps-drive-2026-11-14.gpx',
			'Van-2 2026-11-14.gpx'
		]);
		await fireEvent.click(getByRole('button', { name: 'Picture' }));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved.at(-1)).toMatch(/story\.png$/);
	});

	it('has nothing to save when the export fails', async () => {
		exports(false);
		const view = render(ShareSheet);
		openDrive();
		await fireEvent.click(await view.findByRole('button', { name: 'GPX' }));
		await waitFor(() =>
			expect(view.getByRole('status').textContent).toBe('The GPX file could not be made.')
		);
		expect(view.getByRole('button', { name: /Save/ })).toBeDisabled();
	});

	it('offers no video where the browser records none', async () => {
		keep({ format: 'sticker' });
		const { queryByRole, getByRole, save } = await open();
		expect(queryByRole('button', { name: 'Video' })).toBeNull();
		expect(getByRole('button', { name: 'Sticker' })).toHaveAttribute('aria-pressed', 'true');
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-Zürich-Höngg-Bigton-sticker.png']);
	});

	it('makes the video before it can be saved, without a sticker', async () => {
		canRecord();
		let finish!: (b: Blob) => void;
		vi.mocked(recordVideo).mockImplementation((_c, _p, _t, _s, progress) => {
			progress(0.4);
			return new Promise((r) => (finish = r));
		});
		keep({ format: 'sticker' });
		const view = await open();
		const { getByRole, queryByRole, save, container } = view;
		await fireEvent.click(getByRole('button', { name: 'Video' }));
		expect(queryByRole('button', { name: 'Sticker' })).toBeNull();
		expect(getByRole('button', { name: 'Story' })).toHaveAttribute('aria-pressed', 'true');
		await waitFor(() => expect(getByRole('status').textContent).toBe('Making the video… 40 %'));
		expect(save).toBeDisabled();
		finish(CLIP);
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(container.querySelector('video')).not.toBeNull();
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-Zürich-Höngg-Bigton-story.mp4']);
		// The sticker is still the picture's choice.
		expect(loadChoices()).toMatchObject({ tab: 'video', format: 'sticker' });
		await fireEvent.click(getByRole('button', { name: 'Picture' }));
		await waitFor(() => expect(container.querySelector('video')).toBeNull());
		expect(getByRole('button', { name: 'Sticker' })).toHaveAttribute('aria-pressed', 'true');
	});

	it('starts anew on a changed switch and ends with the sheet', async () => {
		canRecord();
		vi.mocked(recordVideo).mockReturnValue(new Promise(() => {}));
		keep({ tab: 'video' });
		vi.spyOn(history, 'back').mockImplementation(() => {});
		const view = render(ShareSheet);
		openDrive();
		await waitFor(() => expect(recordVideo).toHaveBeenCalledTimes(1));
		await fireEvent.click(view.getByRole('checkbox', { name: 'Coordinates' }));
		await waitFor(() => expect(recordVideo).toHaveBeenCalledTimes(2));
		expect(signalOf(0).aborted).toBe(true);
		expect(signalOf(1).aborted).toBe(false);
		await fireEvent.click(view.getByRole('button', { name: 'Close' }));
		await waitFor(() => expect(signalOf(1).aborted).toBe(true));
	});

	it('starts over after the page was in the background, and says so', async () => {
		canRecord();
		vi.mocked(recordVideo).mockReturnValue(new Promise(() => {}));
		keep({ tab: 'video' });
		const view = render(ShareSheet);
		openDrive();
		await waitFor(() => expect(recordVideo).toHaveBeenCalledTimes(1));
		const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		await fireEvent(document, new Event('visibilitychange'));
		await waitFor(() => expect(signalOf(0).aborted).toBe(true));
		expect(recordVideo).toHaveBeenCalledTimes(1);
		state.mockReturnValue('visible');
		await fireEvent(document, new Event('visibilitychange'));
		await waitFor(() => expect(recordVideo).toHaveBeenCalledTimes(2));
		expect(view.getByRole('status').textContent).toContain('Started over');
	});

	it('says so when a recording ends with nothing', async () => {
		canRecord();
		vi.mocked(recordVideo).mockResolvedValue(null);
		keep({ tab: 'video' });
		const view = render(ShareSheet);
		openDrive();
		await waitFor(() =>
			expect(view.getByRole('status').textContent).toBe('The video could not be made.')
		);
		expect(recordVideo).toHaveBeenCalledTimes(1);
		expect(view.getByRole('button', { name: /Save/ })).toBeDisabled();
	});

	it.each([
		['beside the link’s choices where the sheet is wide', true],
		['not at all on a phone’s Link tab', false]
	])('shows the preview %s', async (_, wide) => {
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(media) =>
				({
					media,
					matches: wide,
					addEventListener: () => {},
					removeEventListener: () => {}
				}) as unknown as MediaQueryList
		);
		const view = await open();
		await fireEvent.click(view.getByRole('button', { name: 'Link' }));
		expect(!!view.queryByLabelText('Preview of the picture')).toBe(wide);
		// The picture's own choices stay with its tab.
		expect(view.queryByRole('button', { name: 'Sticker' })).toBeNull();
		expect(view.queryByRole('button', { name: /Save/ })).toBeNull();
		expect(view.getByRole('button', { name: /Create link/ })).toBeVisible();
	});

	it('closes on the back button without going back again', async () => {
		const back = vi.spyOn(history, 'back').mockImplementation(() => {});
		await open();
		window.dispatchEvent(new PopStateEvent('popstate'));
		expect(get(shareTarget)).toBeNull();
		expect(back).not.toHaveBeenCalled();
	});

	it('closing it takes its history entry along', async () => {
		const back = vi.spyOn(history, 'back').mockImplementation(() => {});
		const { getByRole } = await open();
		await fireEvent.click(getByRole('button', { name: 'Close' }));
		expect(get(shareTarget)).toBeNull();
		expect(back).toHaveBeenCalledTimes(1);
	});
});
