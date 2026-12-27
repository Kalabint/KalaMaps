import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DARK_CITY_LABEL } from '$lib/utils/mapPalette';
import { mountPlaceLabels } from '$lib/utils/placeLabels';

function fakeMap() {
	const paint: Record<string, unknown> = {};
	let layer = false;
	let source = false;
	const map = {
		getContainer: () => document.body,
		getStyle: () => ({ layers: [] }),
		isStyleLoaded: () => true,
		addSource: () => (source = true),
		addLayer: () => (layer = true),
		getSource: () => (source ? { setData: vi.fn() } : undefined),
		getLayer: () => (layer ? {} : undefined),
		setPaintProperty: (_id: string, prop: string, value: unknown) => (paint[prop] = value),
		removeLayer: () => (layer = false),
		removeSource: () => (source = false),
		off: vi.fn(),
		style: {}
	};
	return { map: map as never, paint };
}

/** The app's mode and the map's own look, as hooks.server.ts writes them on the root. */
function look(theme: 'dark' | 'bright', map: 'dark' | 'bright') {
	document.documentElement.dataset.theme = theme;
	document.documentElement.dataset.map = map;
}

beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn()
	}));
	// jsdom resolves no light-dark(): answer with what was asked, and in which scheme.
	vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
		const e = el as HTMLElement;
		return { color: `${e.className} ${e.style.color}` } as CSSStyleDeclaration;
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	delete document.documentElement.dataset.theme;
	delete document.documentElement.dataset.map;
});

const onDark = {
	'text-color': DARK_CITY_LABEL.colour,
	'text-halo-color': DARK_CITY_LABEL.halo
};
const onBright = {
	'text-color': 'km-on-bright var(--km-text-strong)',
	'text-halo-color': 'km-on-bright var(--km-surface-sunk)'
};

describe('mountPlaceLabels', () => {
	it('wears the city names colours on a dark map under a bright app', () => {
		look('bright', 'dark');
		const { map, paint } = fakeMap();
		mountPlaceLabels(map).destroy();
		expect(paint).toEqual(onDark);
	});

	it('wears the light colours on a bright map under a dark app', () => {
		look('dark', 'bright');
		const { map, paint } = fakeMap();
		mountPlaceLabels(map).destroy();
		expect(paint).toEqual(onBright);
	});

	it('turns with the map look', async () => {
		look('dark', 'bright');
		const { map, paint } = fakeMap();
		const labels = mountPlaceLabels(map);
		look('dark', 'dark');
		await vi.waitFor(() => expect(paint).toEqual(onDark));
		labels.destroy();
	});
});
