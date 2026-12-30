import { render, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import TrafficControls from '$lib/components/insights/TrafficControls.svelte';
import TrafficOverlay from '$lib/components/insights/TrafficOverlay.svelte';
import { collapseMode, trafficShow } from '$lib/stores/h3HeatmapStore';
import type { TrafficState } from '$lib/utils/trafficLayer';

beforeEach(() => {
	trafficShow.set('cells');
	collapseMode.set('day');
});

const view = (status: 'zoom' | 'ready' | 'loading') =>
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
	it('puts nothing on the map while the streams run, and the reason when there are none', () => {
		const ready = render(TrafficOverlay, { props: { view: view('ready'), onunpin: () => {} } });
		expect(ready.queryByRole('button')).toBeNull();
		expect(ready.container.querySelector('.flow-bar')).toBeNull();
		ready.unmount();
		const out = render(TrafficOverlay, { props: { view: view('zoom'), onunpin: () => {} } });
		expect(out.getByText('Zoom in to see the flow')).toBeTruthy();
	});

	it('leaves a flow still loading to the loading indicator', () => {
		const out = render(TrafficOverlay, { props: { view: view('loading'), onunpin: () => {} } });
		expect(out.container.querySelector('.flow-bar')).toBeNull();
	});
});
