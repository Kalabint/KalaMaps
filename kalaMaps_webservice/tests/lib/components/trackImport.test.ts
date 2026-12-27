/** The upload loop of the import card: every batch once, in order, also after Stop. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import TrackImport from '../../../src/routes/(protected)/settings/devices/TrackImport.svelte';
import { IMPORT_BATCH } from '../../../src/lib/shared/trackImport';
import type { ToWorker, FromWorker } from '../../../src/lib/utils/trackImport/import.worker';

const points = 2 * IMPORT_BATCH + 1;

/** Answers like the worker, one task later; a batch's first row carries its start. */
class FakeWorker {
	onmessage: ((e: { data: FromWorker }) => void) | null = null;
	terminate = vi.fn();
	postMessage(m: ToWorker) {
		const data: FromWorker =
			m.type === 'batch'
				? { type: 'batch', from: m.from, rows: [[m.from, 1, 2, null, null, null, null, 0]] }
				: {
						type: 'summary',
						summary: {
							files: [],
							points,
							first: 0,
							last: 1,
							km: 0,
							bounds: null,
							derived: 0,
							key: 'a'.repeat(16)
						}
					};
		setTimeout(() => this.onmessage?.({ data }));
	}
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('TrackImport', () => {
	it('sends every batch once, and all again from the start after Stop and Continue', async () => {
		vi.stubGlobal('Worker', FakeWorker);
		const calls: [string, number | undefined][] = [];
		let release: (() => void) | null = null;
		vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
			const from = JSON.parse(init.body).fixes?.[0]?.[0] as number | undefined;
			calls.push([url, from]);
			// the second batch of the first run hangs until after Continue
			if (calls.length === 3) await new Promise<void>((r) => (release = r));
			return { ok: true, json: async () => ({ deviceId: 7, serverId: 's' }) };
		});
		const { container } = render(TrackImport, { onimported: vi.fn(), onclose: vi.fn() });
		const input = container.querySelector('input[type=file]') as HTMLInputElement;
		await fireEvent.change(input, { target: { files: [new File(['x'], 'a.gpx')] } });
		await fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
		await vi.waitFor(() => expect(release).not.toBeNull());
		await fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
		release!();
		await screen.findByRole('link', { name: 'Show on map' });

		const batches = calls.slice(3).filter(([url]) => url.endsWith('/7'));
		expect(batches.map(([, from]) => from)).toEqual([0, IMPORT_BATCH, 2 * IMPORT_BATCH]);
		expect(calls.at(-1)![0]).toBe('/api/devices/import/7/finish');
	});
});
