// The opacity DeckGLOverlay hands deck for a fading layer: deck draws opacity ** (1 / 2.2),
// so the alpha drawn is the one fade.ts gives, on the steeper ramp for stacked points.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';

const deck = vi.hoisted(() => ({ layers: [] as { id: string; props: { opacity: number } }[] }));
vi.mock('@deck.gl/maplibre', () => ({
	MapLibreOverlay: class {
		setProps(p: { layers: typeof deck.layers }) {
			deck.layers = p.layers;
		}
		finalize() {}
	}
}));

import DeckGLOverlay from '../../../src/lib/components/map/DeckGLOverlay.svelte';
import { FADE, stackedAlpha } from '$lib/utils/fade';

let now = 0;
let frames: (() => void)[] = [];
let renders: (() => void)[] = [];

beforeEach(() => {
	now = 1000;
	frames = [];
	renders = [];
	deck.layers = [];
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
	vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const map = {
	addControl() {},
	removeControl() {},
	on() {},
	off() {},
	once: (_: string, f: () => void) => renders.push(f)
};
const layer = (id: string, extra: object = {}) => ({
	id,
	type: 'ScatterplotLayer',
	props: { data: [{ position: [8, 47] }], opacity: 0.5 },
	...extra
});
const step = (ms: number) => {
	now += ms;
	frames.splice(0).forEach((f) => f());
};
const opacities = () => Object.fromEntries(deck.layers.map((l) => [l.id, l.props.opacity]));

describe('DeckGLOverlay fade opacity', () => {
	it('raises the alpha by 2.2, a stacked layer on its own ramp, and leaves a full layer alone', async () => {
		const configs = [layer('plain'), layer('points', { stacked: true })];
		const { rerender } = render(DeckGLOverlay, { map: map as never, layerConfigs: configs });
		// Drawn once, then the frame the fade-in starts on.
		await rerender({ layerConfigs: [...configs] });
		renders.splice(0).forEach((f) => f());
		step(0);
		step(FADE.ms / 2);
		expect(opacities().plain).toBeCloseTo(0.5 * 0.5 ** 2.2);
		expect(opacities().points).toBeCloseTo(0.5 * stackedAlpha(0.5) ** 2.2);
		step(FADE.ms);
		expect(opacities()).toEqual({ plain: 0.5, points: 0.5 });
		await rerender({ layerConfigs: [] });
		step(FADE.ms / 4);
		expect(opacities().plain).toBeCloseTo(0.5 * 0.75 ** 2.2);
		expect(opacities().points).toBeCloseTo(0.5 * stackedAlpha(0.75) ** 2.2);
	});
});
