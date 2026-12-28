import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';

vi.mock('$app/navigation', () => ({ pushState: vi.fn() }));
vi.mock('$lib/picture/basemap', () => ({ renderBasemap: vi.fn() }));
vi.mock('$lib/picture/places', () => ({ lookupPlaces: vi.fn() }));
vi.mock('$lib/picture/draw', () => ({ drawPicture: vi.fn(), pictureInk: vi.fn() }));
vi.mock('$lib/picture/film', () => ({ pictureFilm: vi.fn(() => () => {}), frameCanvas: vi.fn() }));
vi.mock('$lib/picture/record', async (actual) => ({
	...(await actual<typeof import('$lib/picture/record')>()),
	recordableType: vi.fn(() => null),
	recordVideo: vi.fn()
}));
vi.mock('$lib/utils/tripReplayApi', async () => {
	const { north } = await import('./fixes');
	return { fetchDriveTrack: vi.fn(async () => ({ positions: north(30, 100) })) };
});

import DrivePictureSheet from '$lib/components/DrivePictureSheet.svelte';
import { loadChoices } from '$lib/picture/choices';
import { drawPicture } from '$lib/picture/draw';
import { recordableType, recordVideo } from '$lib/picture/record';
import { lookupPlaces } from '$lib/picture/places';
import { renderBasemap } from '$lib/picture/basemap';
import { openPicture, openReviewPicture, pictureDrive } from '$lib/picture/open';
import type { ReviewData } from '$lib/shared/review';
import { pictureFileName } from '$lib/picture/share';

const DRIVE = {
	serverId: 'a1b2',
	deviceId: 30,
	from: Date.parse('2026-11-14T12:00:00'),
	to: Date.parse('2026-11-14T13:00:00')
};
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
	pictureDrive.set(null);
	Reflect.deleteProperty(navigator, 'share');
	Reflect.deleteProperty(navigator, 'canShare');
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function open() {
	const view = render(DrivePictureSheet);
	openPicture(DRIVE);
	const save = await view.findByRole('button', { name: /Save/ });
	await waitFor(() => expect(save).not.toBeDisabled());
	return { ...view, save };
}

function canShare(share: () => Promise<void>) {
	Object.assign(navigator, { share: vi.fn(share), canShare: () => true });
}

describe('DrivePictureSheet', () => {
	it('saves under the day and the format alone', async () => {
		const { save, queryByRole } = await open();
		expect(queryByRole('button', { name: /Share/ })).toBeNull();
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-story.png']);
		expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toMatchObject({ size: PNG.size });
		expect(pictureFileName(DRIVE.from, 'sticker')).toBe('kalamaps-drive-2026-11-14-sticker.png');
	});

	it('shares the file alone where the browser can', async () => {
		canShare(async () => {});
		const { findByRole } = await open();
		await fireEvent.click(await findByRole('button', { name: /Share/ }));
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
		await fireEvent.click(await findByRole('button', { name: /Share/ }));
		await Promise.resolve();
		await waitFor(() => expect(saved).toHaveLength(n));
	});

	it('remembers the choices', async () => {
		const off = {
			deviceName: false,
			placeNames: false,
			coordinates: false,
			map: false,
			kind: 'picture',
			times: true,
			speed: true,
			height: true,
			other: false
		};
		const first = { format: 'story', ground: 'night', ...off };
		expect(loadChoices()).toEqual(first);
		const { getByRole } = await open();
		await fireEvent.click(getByRole('button', { name: 'Sticker' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Coordinates' }));
		expect(loadChoices()).toEqual({ ...first, format: 'sticker', coordinates: true });
		expect(getByRole('button', { name: 'Day' })).toBeDisabled();
		localStorage.setItem('km-picture', '{"format":"poster"');
		expect(loadChoices()).toEqual(first);
	});

	const drawn = () => vi.mocked(drawPicture).mock.calls.at(-1)![1];
	const said = () => drawn().captions.flatMap((c) => c.parts);

	it('asks for places only when switched on, at the drawn ends, and names the file', async () => {
		const { getByRole, save } = await open();
		expect(lookupPlaces).not.toHaveBeenCalled();
		await fireEvent.click(getByRole('checkbox', { name: 'Device name' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Place names' }));
		await waitFor(() => expect(said()).toContain('Bigton'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-Van-2-Zürich-Höngg-Bigton-story.png']);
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
		localStorage.setItem('km-picture', '{"placeNames":true}');
		render(DrivePictureSheet);
		const figures = { distanceM: 0, drives: 1, drivingS: 0, daysDriven: 1 };
		openReviewPicture({
			serverId: 'a1b2',
			deviceId: 30,
			review: {
				period: '2026-11',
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
			all: true
		});
		await waitFor(() => expect(lookupPlaces).toHaveBeenCalled());
		const [asked, , own] = vi.mocked(lookupPlaces).mock.calls[0];
		expect(own).toEqual(['Yard', undefined]);
		// What the map is asked about is a point of the drawn ways.
		expect(asked[0].lat).toBe(47);
	});

	it('says so and still saves when no place is known', async () => {
		vi.mocked(lookupPlaces).mockResolvedValue(null);
		localStorage.setItem('km-picture', '{"placeNames":true}');
		const { getByRole, save } = await open();
		await waitFor(() => expect(getByRole('status').textContent).toBe('No place names found.'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-story.png']);
		const box = getByRole('checkbox', { name: 'Place names' });
		await fireEvent.click(box);
		await fireEvent.click(box);
		await waitFor(() => expect(lookupPlaces).toHaveBeenCalledTimes(2));
	});

	it('draws the map only once switched on, waits for it, and never for the sticker', async () => {
		let answer!: (image: HTMLCanvasElement) => void;
		vi.mocked(renderBasemap).mockReturnValue(new Promise((r) => (answer = r)));
		const { getByRole, save } = await open();
		expect(renderBasemap).not.toHaveBeenCalled();
		const box = getByRole('checkbox', { name: 'Map' });
		await fireEvent.click(box);
		await waitFor(() => expect(getByRole('status').textContent).toBe('Drawing the map…'));
		expect(save).toBeDisabled();
		const image = document.createElement('canvas');
		answer(image);
		await waitFor(() => expect(save).not.toBeDisabled());
		expect(vi.mocked(drawPicture).mock.calls.at(-1)![5]).toBe(image);
		expect(loadChoices().map).toBe(true);
		const signal = vi.mocked(renderBasemap).mock.calls[0][1];
		await fireEvent.click(getByRole('button', { name: 'Sticker' }));
		expect(box).toBeDisabled();
		expect(box).not.toBeChecked();
		expect(vi.mocked(drawPicture).mock.calls.at(-1)![5]).toBeNull();
		expect(renderBasemap).toHaveBeenCalledTimes(1);
		expect(signal.aborted).toBe(true);
	});

	it('draws the plain ground and says so when there is no map', async () => {
		vi.mocked(renderBasemap).mockResolvedValue(null);
		localStorage.setItem('km-picture', '{"map":true}');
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
		['{"video":true}', 'video'],
		['{"video":false}', 'picture'],
		['{"video":true,"kind":"gpx"}', 'gpx'],
		['{"kind":"kml"}', 'picture']
	])('reads the kept kind of %s as %s', (kept, kind) => {
		localStorage.setItem('km-picture', kept);
		expect(loadChoices().kind).toBe(kind);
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
		localStorage.setItem('km-picture', '{"kind":"gpx","map":true,"placeNames":true}');
		const { getByRole, queryByRole, save } = await open();
		await waitFor(() => expect(getByRole('status').textContent).toBe('2 positions, 1 kB'));
		// the picture's choices are gone, and its map and places are not asked for
		expect(queryByRole('group', { name: 'Format' })).toBeNull();
		expect(queryByRole('checkbox', { name: 'Map' })).toBeNull();
		expect(renderBasemap).not.toHaveBeenCalled();
		expect(lookupPlaces).not.toHaveBeenCalled();
		expect(asked().at(-1)).toContain('device=a1b2%3A30');
		expect(asked().at(-1)).toContain('&times=1&speed=1&height=1&name=0&other=0');
		await fireEvent.click(getByRole('checkbox', { name: 'Other values' }));
		await waitFor(() => expect(asked().at(-1)).toContain('&other=1'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		await fireEvent.click(getByRole('checkbox', { name: 'Height' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Device name' }));
		await waitFor(() => expect(asked().at(-1)).toContain('&height=0&name=1'));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved).toEqual([
			'kalamaps-drive-2026-11-14.gpx',
			'kalamaps-drive-2026-11-14-Van-2.gpx'
		]);
		await fireEvent.click(getByRole('button', { name: 'Picture' }));
		await waitFor(() => expect(save).not.toBeDisabled());
		await fireEvent.click(save);
		expect(saved.at(-1)).toMatch(/story\.png$/);
	});

	it('has nothing to save when the export fails', async () => {
		exports(false);
		const view = render(DrivePictureSheet);
		localStorage.setItem('km-picture', '{"kind":"picture"}');
		openPicture(DRIVE);
		await fireEvent.click(await view.findByRole('button', { name: 'GPX' }));
		await waitFor(() =>
			expect(view.getByRole('status').textContent).toBe('The GPX file could not be made.')
		);
		expect(view.getByRole('button', { name: /Save/ })).toBeDisabled();
	});

	it('offers no video where the browser records none', async () => {
		localStorage.setItem('km-picture', '{"video":true,"format":"sticker"}');
		const { queryByRole, getByRole, save } = await open();
		expect(queryByRole('button', { name: 'Video' })).toBeNull();
		expect(getByRole('button', { name: 'Sticker' })).toHaveAttribute('aria-pressed', 'true');
		await fireEvent.click(save);
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-sticker.png']);
	});

	it('makes the video before it can be saved, without a sticker', async () => {
		canRecord();
		let finish!: (b: Blob) => void;
		vi.mocked(recordVideo).mockImplementation((_c, _p, _t, _s, progress) => {
			progress(0.4);
			return new Promise((r) => (finish = r));
		});
		localStorage.setItem('km-picture', '{"format":"sticker"}');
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
		expect(saved).toEqual(['kalamaps-drive-2026-11-14-story.mp4']);
		// The sticker is still the picture's choice.
		expect(loadChoices()).toMatchObject({ kind: 'video', format: 'sticker' });
		await fireEvent.click(getByRole('button', { name: 'Picture' }));
		await waitFor(() => expect(container.querySelector('video')).toBeNull());
		expect(getByRole('button', { name: 'Sticker' })).toHaveAttribute('aria-pressed', 'true');
	});

	it('starts anew on a changed switch and ends with the sheet', async () => {
		canRecord();
		vi.mocked(recordVideo).mockReturnValue(new Promise(() => {}));
		localStorage.setItem('km-picture', '{"video":true}');
		vi.spyOn(history, 'back').mockImplementation(() => {});
		const view = render(DrivePictureSheet);
		openPicture(DRIVE);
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
		localStorage.setItem('km-picture', '{"video":true}');
		const view = render(DrivePictureSheet);
		openPicture(DRIVE);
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

	it('gives up after three recordings with a hole in them', async () => {
		canRecord();
		vi.mocked(recordVideo).mockResolvedValue(null);
		localStorage.setItem('km-picture', '{"video":true}');
		const view = render(DrivePictureSheet);
		openPicture(DRIVE);
		await waitFor(() =>
			expect(view.getByRole('status').textContent).toBe('The video could not be made.')
		);
		expect(recordVideo).toHaveBeenCalledTimes(3);
		expect(view.getByRole('button', { name: /Save/ })).toBeDisabled();
	});

	it('closes on the back button without going back again', async () => {
		const back = vi.spyOn(history, 'back').mockImplementation(() => {});
		await open();
		window.dispatchEvent(new PopStateEvent('popstate'));
		expect(get(pictureDrive)).toBeNull();
		expect(back).not.toHaveBeenCalled();
	});

	it('closing it takes its history entry along', async () => {
		const back = vi.spyOn(history, 'back').mockImplementation(() => {});
		const { getByRole } = await open();
		await fireEvent.click(getByRole('button', { name: 'Close' }));
		expect(get(pictureDrive)).toBeNull();
		expect(back).toHaveBeenCalledTimes(1);
	});
});
