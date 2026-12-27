import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';

vi.mock('$app/navigation', () => ({ pushState: vi.fn() }));
vi.mock('$lib/picture/draw', () => ({ drawPicture: vi.fn(), pictureInk: vi.fn() }));
vi.mock('$lib/utils/tripReplayApi', async () => {
	const { north } = await import('./fixes');
	return { fetchDriveTrack: vi.fn(async () => ({ positions: north(30, 100) })) };
});

import DrivePictureSheet from '$lib/components/DrivePictureSheet.svelte';
import { loadChoices } from '$lib/picture/choices';
import { openPicture, pictureDrive } from '$lib/picture/open';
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
		vi.fn(async () => ({ ok: true, json: async () => ({ stats: null }) }))
	);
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

	it('hides start and end unless told otherwise, and remembers the choices', async () => {
		expect(loadChoices()).toEqual({ format: 'story', ground: 'night', hideEnds: true });
		const { getByRole } = await open();
		await fireEvent.click(getByRole('checkbox'));
		await fireEvent.click(getByRole('button', { name: 'Sticker' }));
		expect(loadChoices()).toEqual({ format: 'sticker', ground: 'night', hideEnds: false });
		expect(getByRole('button', { name: 'Day' })).toBeDisabled();
		localStorage.setItem('km-picture', '{"format":"poster"');
		expect(loadChoices().hideEnds).toBe(true);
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
