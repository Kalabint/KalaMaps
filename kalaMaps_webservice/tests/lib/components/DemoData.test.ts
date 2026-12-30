import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { readable } from 'svelte/store';
import { get } from 'svelte/store';

let isAdmin = true;
let devices: { serverId: string; id: number; uniqueId?: string }[] = [];
vi.mock('$app/stores', () => ({
	page: {
		subscribe: (fn: (v: unknown) => void) =>
			readable({ data: { user: { isAdmin }, authorizedDevices: devices } }).subscribe(fn)
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn().mockResolvedValue(undefined) }));
vi.mock('$lib/confirm/store', () => ({ askConfirm: vi.fn() }));
vi.mock('$lib/utils/live/traccar_ws', () => ({ resyncTRCWebSocket: vi.fn() }));

import DemoData, { frameDemoWith } from '$lib/components/DemoData.svelte';
import { askConfirm } from '$lib/confirm/store';
import { resyncTRCWebSocket } from '$lib/utils/live/traccar_ws';
import { selectedDevices } from '$lib/stores/devices';
import { LiveData } from '$lib/stores/shared';
import { tileRevision } from '$lib/utils/trackTiles';

const demo = { serverId: 'osmand', id: 2, uniqueId: 'demo:early' };
const phone = { serverId: 'osmand', id: 3, uniqueId: 'demo:mine' };
const answer = (body: unknown, ok = true) =>
	({ ok, status: ok ? 200 : 409, statusText: '', json: async () => body }) as Response;
const state = (pct: number, loading: boolean) => ({
	devices: 4,
	pct,
	loading,
	failed: false
});
const fetchMock = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	isAdmin = true;
	devices = [];
	fetchMock.mockReset();
	fetchMock.mockResolvedValue(answer(state(100, false)));
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('DemoData', () => {
	it('offers the demo to an administrator only, and says why it was refused', async () => {
		fetchMock.mockResolvedValue(
			answer({ message: 'Demo data needs a KalaMaps without devices.' }, false)
		);
		const { getByText, findByRole } = render(DemoData, { kind: 'offer' });
		await fireEvent.click(getByText('Try it with demo data'));
		expect(fetchMock).toHaveBeenCalledWith('/api/demo', { method: 'POST' });
		expect(await findByRole('alert')).toHaveTextContent('without devices');

		isAdmin = false;
		expect(render(DemoData, { kind: 'offer' }).container.textContent?.trim()).toBe('');
	});

	it('frames the demo only once it is added, with the camera noted at the press', async () => {
		const run = vi.fn();
		const order: string[] = [];
		const undo = frameDemoWith(() => {
			order.push('noted');
			return run;
		});
		fetchMock.mockImplementationOnce(async () => {
			order.push('posted');
			return answer({ message: 'no' }, false);
		});
		const { getByText } = render(DemoData, { kind: 'offer' });
		await fireEvent.click(getByText('Try it with demo data'));
		expect(order).toEqual(['noted', 'posted']);
		expect(run).not.toHaveBeenCalled();
		await fireEvent.click(getByText('Try it with demo data'));
		await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
		undo();
		await fireEvent.click(getByText('Try it with demo data'));
		expect(order.filter((x) => x === 'noted')).toHaveLength(2);
	});

	it('has no line without a demo device, whatever another identifier looks like', () => {
		devices = [phone];
		const { queryByText } = render(DemoData, { kind: 'line' });
		expect(queryByText('Remove demo data')).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('asks again while loading, and redraws after the first week and at the end', async () => {
		vi.useFakeTimers();
		devices = [demo];
		selectedDevices.setAll([{ serverId: 'osmand', deviceId: 2 }]);
		for (const next of [state(0, true), state(9, true), state(45, true)])
			fetchMock.mockResolvedValueOnce(answer(next));
		const before = get(tileRevision);
		const { getByText, queryByText } = render(DemoData, { kind: 'line' });
		await vi.advanceTimersByTimeAsync(0);
		expect(getByText('Loading 0 %')).toBeInTheDocument();
		expect(resyncTRCWebSocket).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		// the first week: other tile addresses, the live socket left alone
		expect(get(tileRevision)).toBe(before + 1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(getByText('Loading 45 %')).toBeInTheDocument();
		expect(resyncTRCWebSocket).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		expect(queryByText(/^Loading/)).toBeNull();
		expect(resyncTRCWebSocket).toHaveBeenCalledTimes(1);
		// other tile addresses each time, and the selection is left alone
		expect(get(tileRevision)).toBe(before + 2);
		expect(get(selectedDevices)).toEqual([{ serverId: 'osmand', deviceId: 2 }]);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it('removes only after the question, and takes the four off the map', async () => {
		devices = [demo, phone];
		selectedDevices.setAll([
			{ serverId: 'osmand', deviceId: 2 },
			{ serverId: 'osmand', deviceId: 3 }
		]);
		LiveData.set({
			devices: {},
			positions: { 'osmand:2': {}, 'osmand:3': {} },
			events: []
		} as never);
		const { getByText } = render(DemoData, { kind: 'line' });
		const deletes = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').length;

		vi.mocked(askConfirm).mockResolvedValueOnce(false);
		await fireEvent.click(getByText('Remove demo data'));
		expect(deletes()).toBe(0);

		vi.mocked(askConfirm).mockResolvedValueOnce(true);
		await fireEvent.click(getByText('Remove demo data'));
		await vi.waitFor(() => expect(get(selectedDevices)).toEqual([{ serverId: 'osmand', deviceId: 3 }]));
		expect(deletes()).toBe(1);
		expect(Object.keys(get(LiveData).positions ?? {})).toEqual(['osmand:3']);
	});
});
