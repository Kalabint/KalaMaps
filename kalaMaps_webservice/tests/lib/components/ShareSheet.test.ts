import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import ShareSheet from '$lib/components/ShareSheet.svelte';
import { shareTarget, type PictureReview } from '$lib/share/open';
import type { OwnShare } from '$lib/shared/shareRequest';
import { loadPlaces } from '$lib/stores/places';

vi.mock('$app/navigation', () => ({ pushState: vi.fn(), invalidateAll: vi.fn() }));
vi.mock('$lib/picture/record', () => ({ recordableType: () => 'video/mp4' }));
/** Loaded only when a picture's tab shows. */
const pictureLoaded = vi.hoisted(() => vi.fn());
vi.mock('$lib/components/SharePicture.svelte', async () => {
	pictureLoaded();
	return { default: (await import('../../stubs/MapShellStub.svelte')).default };
});

beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
		this.open = false;
	};
});
afterEach(() => {
	cleanup();
	shareTarget.set(null);
	localStorage.clear();
});

const REF = { serverId: 'a1b2', deviceId: 30 };
const DRIVE = { ...REF, drive: { from: 0, to: 1 } };

async function open(target: Parameters<typeof shareTarget.set>[0]) {
	const view = render(ShareSheet);
	shareTarget.set(target);
	await view.findByRole('button', { name: 'Close' });
	// The sheet reads what is stored once it is open.
	await new Promise((r) => setTimeout(r));
	return view;
}
const tabs = (view: Awaited<ReturnType<typeof open>>) =>
	[...(view.queryByRole('group', { name: 'As' })?.querySelectorAll('button') ?? [])].map(
		(b) => `${b.textContent?.trim()}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`
	);
const places = (view: Awaited<ReturnType<typeof open>>) =>
	view.getByRole('switch', { name: 'Names of my places' });

describe('ShareSheet', () => {
	it('a drive opens on the picture, loading its code then, and keeps the tab chosen', async () => {
		render(ShareSheet);
		await new Promise((r) => setTimeout(r));
		expect(pictureLoaded).not.toHaveBeenCalled();
		cleanup();
		const view = await open(DRIVE);
		expect(tabs(view)).toEqual(['Link', 'Picture*', 'Video', 'GPX']);
		await waitFor(() => expect(pictureLoaded).toHaveBeenCalled());
		await fireEvent.click(view.getByRole('button', { name: 'GPX' }));
		cleanup();
		shareTarget.set(null);
		expect(tabs(await open(DRIVE))).toEqual(['Link', 'Picture', 'Video', 'GPX*']);
	});

	it('opens a link that exists on Link, leaving the kept tab alone', async () => {
		localStorage.setItem('km-share-3', '{"tab":"gpx"}');
		const share = { url: '/tripshare/abc', expiresAt: null } as OwnShare;
		const view = await open({ ...DRIVE, share });
		expect(tabs(view)).toEqual(['Link*', 'Picture', 'Video', 'GPX']);
		expect(localStorage.getItem('km-share-3')).toBe('{"tab":"gpx"}');
		await fireEvent.click(view.getByRole('button', { name: 'Picture' }));
		expect(tabs(view)).toEqual(['Link', 'Picture*', 'Video', 'GPX']);
	});

	const review = (as: 'picture' | 'video') => ({ ...REF, as, period: {} as PictureReview });

	it('opens a review on what was asked for and leaves the drives’ tab alone', async () => {
		localStorage.setItem('km-share-3', '{"tab":"gpx"}');
		const view = await open(review('video'));
		expect(tabs(view)).toEqual(['Picture', 'Video*']);
		await fireEvent.click(view.getByRole('button', { name: 'Picture' }));
		expect(tabs(view)).toEqual(['Picture*', 'Video']);
		expect(localStorage.getItem('km-share-3')).toBe('{"tab":"gpx"}');
		cleanup();
		shareTarget.set(null);
		expect(tabs(await open(review('picture')))).toEqual(['Picture*', 'Video']);
	});

	it('the live position is a link only, whatever tab a drive left', async () => {
		localStorage.setItem('km-share-3', '{"tab":"picture"}');
		const view = await open(REF);
		expect(tabs(view)).toEqual([]);
		expect(view.getByRole('heading').textContent?.trim()).toBe('Share position');
		expect(view.getByRole('button', { name: /Create link/ })).toBeVisible();
	});

	it('writes the time until which a position is shared with a dot, as it is left', async () => {
		const view = await open(REF);
		await fireEvent.click(view.getByRole('button', { name: 'Until' }));
		const field = view.getByRole('textbox', { name: 'Until when today' }) as HTMLInputElement;
		expect(field.value).toMatch(/^\d\d\.00$/);
		await fireEvent.input(field, { target: { value: '1730' } });
		await fireEvent.blur(field);
		expect(field.value).toBe('17.30');
	});

	it('has one value for the names the link and the picture both show, on at first', async () => {
		localStorage.setItem('km.share.2', '{"places":false}');
		const view = await open(DRIVE);
		await fireEvent.click(view.getByRole('button', { name: 'Link' }));
		expect(places(view)).toBeChecked();
		expect(view.getByRole('switch', { name: 'Device name' })).toBeChecked();
		await fireEvent.click(places(view));
		await fireEvent.click(view.getByRole('switch', { name: 'Speed' }));
		const kept = JSON.parse(localStorage.getItem('km-share-3')!);
		// The GPX file's "Speed" is another switch.
		expect(kept).toMatchObject({ placeNames: false, linkSpeed: false, speed: true });
	});

	it('offers the last known position with its age, from "Now" only, on at first', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => ({
				ok: true,
				json: async () =>
					url.startsWith('/api/shares?')
						? { driveStart: Date.now() - 60_000, lastFix: Date.now() - 3 * 86_400_000 }
						: {}
			}))
		);
		const view = await open(REF);
		const last = await view.findByRole('switch', { name: 'Last known position, 3 d ago' });
		expect(last).toBeChecked();
		await fireEvent.click(view.getByRole('button', { name: /This drive/ }));
		expect(view.queryByRole('switch', { name: /Last known position/ })).toBeNull();
		vi.unstubAllGlobals();
	});

	/** The account's places, as /api/places lists them; `list` can grow while the sheet is open. */
	const withPlaces = (list: { id: number; name: string }[]) =>
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => ({ places: [...list] }) }))
		);
	const way = (view: Awaited<ReturnType<typeof open>>) =>
		view.getByRole('switch', { name: 'Way ahead and arrival' });

	it('leaves the way ahead off when the remembered place is gone', async () => {
		localStorage.setItem('km-share-3', '{"way":true,"placeId":9}');
		withPlaces([{ id: 1, name: 'Bay' }]);
		const view = await open(REF);
		await waitFor(() => expect(way(view)).not.toBeDisabled());
		expect(way(view)).not.toBeChecked();
		expect(view.queryByRole('combobox')).toBeNull();
		vi.unstubAllGlobals();
	});

	it('keeps the place shown at switching on, though a new one sorts first', async () => {
		const list = [{ id: 1, name: 'Bay' }];
		withPlaces(list);
		const view = await open(REF);
		await waitFor(() => expect(way(view)).not.toBeDisabled());
		await fireEvent.click(way(view));
		expect(JSON.parse(localStorage.getItem('km-share-3')!)).toMatchObject({ way: true, placeId: 1 });
		list.unshift({ id: 2, name: 'Alp' });
		await loadPlaces();
		await waitFor(() => expect(view.getByRole('combobox').children).toHaveLength(2));
		expect((view.getByRole('combobox') as HTMLSelectElement).value).toBe('1');
		vi.unstubAllGlobals();
	});

	it('changes a link that exists, each switch saved as it is set', async () => {
		const state = { live: true, maker: 'me', name: true, speed: true, places: false, to: 1 };
		const saved: unknown[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === '/api/places')
					return Response.json({
						places: [
							{ id: 1, name: 'Bay' },
							{ id: 2, name: 'Alp' }
						]
					});
				if (init?.method === 'PATCH') {
					const change = JSON.parse(init.body as string);
					saved.push(change);
					if (change.name === false) return new Response('{}', { status: 404 });
					Object.assign(state, change);
				}
				return Response.json({ ...state, last: false, lastFix: null, protected: false });
			})
		);
		const share = { id: 'h', url: '/tripshare/abc', expiresAt: null, live: true };
		const view = await open({ ...REF, share, edit: true });
		const list = (await view.findByRole('combobox')) as HTMLSelectElement;
		await waitFor(() => expect(list.value).toBe('1'));
		expect(view.queryByRole('button', { name: /Create link/ })).toBeNull();
		await fireEvent.change(list, { target: { value: '2' } });
		await waitFor(() => expect(saved).toEqual([{ to: 2 }]));
		// A refused save leaves the switch on what the link still is.
		await fireEvent.click(view.getByRole('switch', { name: 'Device name' }));
		await view.findByRole('alert');
		expect(view.getByRole('switch', { name: 'Device name' })).toBeChecked();
		// The next link's switches stay as they were.
		expect(localStorage.getItem('km-share-3')).toBeNull();
		vi.unstubAllGlobals();
	});
});
