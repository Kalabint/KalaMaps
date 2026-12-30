import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import TrafficControls from '$lib/components/insights/TrafficControls.svelte';
import TrafficOverlay from '$lib/components/insights/TrafficOverlay.svelte';
import { activeNotice } from '$lib/notices/store';
import { collapseMode, trafficShow } from '$lib/stores/h3HeatmapStore';
import type { TrafficState } from '$lib/utils/trafficLayer';

beforeEach(() => {
	trafficShow.set('cells');
	collapseMode.set('day');
});

const view = (status: 'zoom' | 'empty' | 'ready' | 'loading') =>
	({ loaded: [], flow: { status, allHours: false }, pinned: null, hover: null }) as unknown as
		TrafficState;
const controls = (v: TrafficState | null = null) =>
	render(TrafficControls, { props: { h3Mode: 'light', view: v, ontoggleplay: () => {} } });

describe('TrafficControls', () => {
	it('shows the cells by default, with their colour and 3D choices', () => {
		const { queryByText } = controls();
		expect(get(trafficShow)).toBe('cells');
		expect(queryByText('Speed P50')).not.toBeNull();
		expect(queryByText('3D')).not.toBeNull();
	});

	it('under Flow keeps the hour and drops the cell choices, with nothing to pause', async () => {
		const { getByText, queryByText, queryByTitle, getByLabelText } = controls();
		await fireEvent.click(getByText('Flow'));
		expect(get(trafficShow)).toBe('flow');
		expect(getByLabelText('Hour of day')).toBeTruthy();
		for (const gone of ['Speed P50', '3D', 'Speed band']) expect(queryByText(gone)).toBeNull();
		expect(queryByTitle('Play')).toBeNull();
		expect(queryByText('Pause')).toBeNull();
	});

	it('says to zoom in where there is no flow', () => {
		trafficShow.set('flow');
		expect(controls(view('zoom')).getByText('Zoom in to see the flow')).toBeTruthy();
	});
});

describe('TrafficOverlay', () => {
	const overlay = (status: Parameters<typeof view>[0]) =>
		render(TrafficOverlay, { props: { view: view(status), onunpin: () => {} } });

	it('says in the mildest notice why there is no flow, for as long as that holds', async () => {
		const out = overlay('zoom');
		await tick();
		expect(get(activeNotice)).toMatchObject({
			severity: 'local',
			message: 'Zoom in to see the flow'
		});
		await out.rerender({ view: view('empty') });
		expect(get(activeNotice)?.message).toBe('No traffic recorded here');
		await out.rerender({ view: view('ready') });
		expect(get(activeNotice)).toBeNull();
	});

	it('takes the notice along when the layer goes', async () => {
		const out = overlay('zoom');
		await tick();
		out.unmount();
		expect(get(activeNotice)).toBeNull();
	});

	it('does not raise it again for a view that says the same', async () => {
		const out = overlay('zoom');
		await tick();
		const first = get(activeNotice);
		await out.rerender({ view: view('zoom') });
		expect(get(activeNotice)).toBe(first);
	});

	it('leaves a flow still loading to the loading indicator', async () => {
		overlay('loading');
		await tick();
		expect(get(activeNotice)).toBeNull();
	});
});
