import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';

// What the open page does when its link's sharer switches something.
const invalidateAll = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$app/navigation', () => ({ invalidateAll }));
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

describe('a changed link on the open page', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('reads the page, the track and the way ahead anew', async () => {
		const asked: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				asked.push(url);
				return Response.json({ positions: [], metadata: { detail: 'full' } });
			})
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
		await waitFor(() => expect(socket).toBeDefined());

		asked.length = 0;
		socket.onmessage!({ data: '{"changed":true}' });

		await waitFor(() => expect(asked.some((u) => !u.includes('ahead'))).toBe(true));
		expect(invalidateAll).toHaveBeenCalledOnce();
		expect(asked.some((u) => u.includes('?ahead=1'))).toBe(true);
	});
});
