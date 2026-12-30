// DeckGLOverlay makes deck.gl take new layers over at once, through internals: the
// overlay's Deck, its LayerManager and updateLayers. The second block pins them.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte';

const log = vi.hoisted(() => ({ calls: [] as string[], internals: true }));
vi.mock('@deck.gl/maplibre', () => ({
	MapLibreOverlay: class {
		_deck = log.internals
			? { layerManager: { updateLayers: () => log.calls.push('updateLayers') } }
			: undefined;
		setProps() {
			log.calls.push('setProps');
		}
		finalize() {}
	}
}));

import DeckGLOverlay from '../../../src/lib/components/map/DeckGLOverlay.svelte';

const map = { addControl() {}, removeControl() {}, on() {}, off() {}, once() {} };
const marker = (lat: number) => ({
	id: 'marker',
	type: 'ScatterplotLayer',
	props: { data: [{ position: [8, lat] }] }
});

async function moveMarker() {
	const { rerender } = render(DeckGLOverlay, { map: map as never, layerConfigs: [marker(47)] });
	log.calls = [];
	await rerender({ layerConfigs: [marker(47.1)] });
}

describe('DeckGLOverlay new layers', () => {
	beforeEach(() => {
		log.calls = [];
		log.internals = true;
	});

	it('are taken over by deck in the same call', async () => {
		await moveMarker();
		expect(log.calls.slice(0, 2)).toEqual(['setProps', 'updateLayers']);
	});

	it('are only handed over where the internals are missing', async () => {
		log.internals = false;
		await moveMarker();
		expect(log.calls).toContain('setProps');
		expect(log.calls).not.toContain('updateLayers');
	});
});

describe('the installed deck.gl', () => {
	it('LayerManager.updateLayers takes over what setProps left pending', async () => {
		const { CompositeLayer, LayerManager } = await vi.importActual<
			typeof import('@deck.gl/core')
		>('@deck.gl/core');
		class Empty extends CompositeLayer {
			static layerName = 'Empty';
			renderLayers() {
				return [];
			}
		}
		const manager = new LayerManager({} as never, {});
		manager.setProps({ layers: [new Empty({ id: 'marker' })] });
		expect(manager.getLayers()).toHaveLength(0);
		manager.updateLayers();
		expect(manager.getLayers().map((l) => l.id)).toEqual(['marker']);
	});

	it('Deck keeps it as layerManager, and the overlay keeps its Deck as _deck', async () => {
		const { Deck } = await vi.importActual<typeof import('@deck.gl/core')>('@deck.gl/core');
		const { MapLibreOverlay } =
			await vi.importActual<typeof import('@deck.gl/maplibre')>('@deck.gl/maplibre');
		const source = (o: object, name: string) =>
			String((o as unknown as Record<string, unknown>)[name]);
		expect(source(Deck.prototype, '_onRenderFrame')).toContain('this.layerManager.updateLayers()');
		expect(source(MapLibreOverlay.prototype, '_onAddInterleaved')).toContain('this._deck');
	});
});
