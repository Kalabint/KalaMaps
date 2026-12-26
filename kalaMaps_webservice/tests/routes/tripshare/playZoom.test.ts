import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';

vi.mock('$app/state', () => ({ page: { params: { token: 't' } } }));
vi.mock(
	'$lib/components/map/MapShell.svelte',
	() => import('../../stubs/MapShellStub.svelte')
);

const camera = vi.hoisted(() => ({
	followZoom: 0,
	beginFollow: [] as (number | undefined)[],
	zoomFollow: [] as number[],
	gesture: () => {}
}));
vi.mock('$lib/utils/viewport/ViewportManager', () => ({
	ViewportManager: class {
		constructor(_map: unknown, _view: unknown, opts: { onUserGesture: () => void }) {
			camera.gesture = opts.onUserGesture;
		}
		get followZoom() {
			return camera.followZoom;
		}
		zoomFollow(zoom: number) {
			camera.zoomFollow.push(zoom);
		}
		beginFollow(_source: unknown, zoom?: number) {
			camera.beginFollow.push(zoom);
		}
		goTo() {}
		fitBounds() {}
		endFollow() {}
		pushFix() {}
		noteInputFix() {}
		destroy() {}
	}
}));

import ShareViewer from '../../../src/routes/tripshare/[token]/ShareViewer.svelte';

const START = Date.UTC(2026, 0, 1);
const positions = Array.from({ length: 60 }, (_, i) => ({
	ts: START + i * 10_000,
	lat: 47 + i * 0.001,
	lng: 8,
	speed: 40,
	course: 0,
	alt: 400
}));

const data = {
	locked: false as const,
	viewFrom: new Date(START).toISOString(),
	viewTo: new Date(positions[positions.length - 1].ts).toISOString(),
	layerConfig: []
};

const zoomAt = (speed: number) => Math.max(9, 15 - Math.log2(speed));

describe('Tripshare play zoom', () => {
	beforeEach(() => {
		camera.beginFollow = [];
		camera.zoomFollow = [];
		vi.stubGlobal('requestAnimationFrame', () => 0);
		vi.stubGlobal('cancelAnimationFrame', () => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ positions, metadata: { detail: 'full' } }))
		);
		vi.stubGlobal(
			'WebSocket',
			class {
				close() {}
			}
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	/** The page, playing and following at 10×. */
	async function playing() {
		render(ShareViewer, { data: data as never });
		const play = await waitFor(() => screen.getByRole('button', { name: 'Abspielen' }));
		camera.gesture(); // the viewer moved the camera: play engages without the intro
		await fireEvent.click(play);
		return {
			speed: screen.getByRole('button', { name: 'Wiedergabe-Tempo' }),
			follow: screen.getByRole('button', { name: 'Kamera folgt dem Gerät' })
		};
	}

	it('takes the camera to the zoom of the new speed', async () => {
		const { speed } = await playing();
		expect(camera.beginFollow).toEqual([zoomAt(10)]);

		camera.followZoom = zoomAt(10) + 0.2;
		await fireEvent.click(speed); // 60×
		camera.followZoom = zoomAt(60);
		await fireEvent.click(speed); // 1×

		expect(camera.zoomFollow).toEqual([zoomAt(60), zoomAt(1)]);
	});

	it('leaves a zoom the viewer chose', async () => {
		const { speed } = await playing();

		camera.followZoom = zoomAt(10) + 0.3;
		await fireEvent.click(speed);

		expect(camera.zoomFollow).toEqual([]);
	});

	it('follows again at the play zoom, and at the live one once paused', async () => {
		const { speed, follow } = await playing();
		await fireEvent.click(follow); // off
		camera.followZoom = zoomAt(10);
		await fireEvent.click(speed);
		expect(camera.zoomFollow).toEqual([]);

		await fireEvent.click(follow); // on, playing
		await fireEvent.click(follow); // off
		await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
		await fireEvent.click(follow); // on, paused

		expect(camera.beginFollow).toEqual([zoomAt(10), zoomAt(60), undefined]);
	});
});
