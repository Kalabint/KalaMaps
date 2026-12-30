import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/svelte';

vi.mock('$app/state', () => ({ page: { params: { token: 't' } } }));
vi.mock('$lib/components/map/MapShell.svelte', () => import('../../stubs/MapShellStub.svelte'));
vi.mock('$lib/utils/viewport/ViewportManager', () => ({
	ViewportManager: class {
		goTo() {}
		fitBounds() {}
		beginFollow() {}
		endFollow() {}
		pushFix() {}
		destroy() {}
	}
}));

import ShareViewer from '../../../src/routes/tripshare/[token]/ShareViewer.svelte';

const made = Date.now() - 3_600_000;

describe('the last known position on the page', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('stands in for the track until the first fix, which replaces it', async () => {
		const last = { ts: made - 72 * 3_600_000, lat: 1, lng: 2 };
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ positions: [], metadata: { detail: 'full' }, last }))
		);
		let socket!: { onmessage?: (e: { data: string }) => void };
		vi.stubGlobal(
			'WebSocket',
			class {
				constructor() {
					socket = this as typeof socket;
				}
				close() {}
			}
		);
		render(ShareViewer, {
			data: {
				locked: false,
				live: true,
				speed: true,
				endsAt: null,
				name: null,
				viewFrom: new Date(made).toISOString(),
				viewTo: null,
				layerConfig: [],
				places: []
			} as never
		});

		// No track, so no timeline, and the page no longer says it waits in the middle of the map.
		await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
		expect(screen.queryByRole('slider')).toBeNull();

		socket.onmessage!({
			data: JSON.stringify({
				positions: [{ fixTime: new Date().toISOString(), latitude: 1.5, longitude: 2.5 }]
			})
		});
		await waitFor(() => expect(screen.getByRole('slider')).toBeInTheDocument());
		expect(screen.getByRole('slider').getAttribute('aria-valuemin')).not.toBe(String(last.ts));
	});
});
