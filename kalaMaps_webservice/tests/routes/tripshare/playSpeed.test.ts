import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';

vi.mock('$app/state', () => ({ page: { params: { token: 't' } } }));
vi.mock(
	'$lib/components/map/MapShell.svelte',
	() => import('../../stubs/MapShellStub.svelte')
);
vi.mock('$lib/utils/viewport/ViewportManager', () => ({
	ViewportManager: class {
		goTo() {}
		fitBounds() {}
		beginFollow() {}
		endFollow() {}
		pushFix() {}
		noteInputFix() {}
		destroy() {}
	}
}));

import ShareViewer from '../../../src/routes/tripshare/[token]/ShareViewer.svelte';

const START = Date.UTC(2026, 0, 1);
// Fixes 10 s apart: no data gap, so the clock never fast-forwards on its own.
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
	live: false,
	speed: true,
	startHidden: false,
	endsAt: null,
	name: null,
	viewFrom: new Date(START).toISOString(),
	viewTo: new Date(positions[positions.length - 1].ts).toISOString(),
	layerConfig: [],
	places: []
};

describe('Tripshare playback speed', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('runs the first play at the speed the chip shows', async () => {
		let frames: FrameRequestCallback[] = [];
		vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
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
		const frame = (now: number) => {
			const due = frames;
			frames = [];
			for (const cb of due) cb(now);
		};

		render(ShareViewer, { data: data as never });
		const play = await waitFor(() => screen.getByRole('button', { name: 'Play' }));
		const chip = screen.getByRole('button', { name: 'Playback speed' });
		const shown = parseInt(chip.textContent ?? '', 10);
		expect(shown).toBe(10);

		await fireEvent.click(play);
		frame(0);
		frame(1000); // one second of wall time
		await tick();

		const playhead = Number(screen.getByRole('slider').getAttribute('aria-valuenow'));
		expect(playhead - START).toBe(shown * 1000);
	});
});
