import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';

const made = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@deck.gl/maplibre', () => ({
	MapLibreOverlay: class {
		constructor(props: Record<string, unknown>) {
			made.push(props);
		}
		setProps() {}
		finalize() {}
	}
}));

import DeckGLOverlay from '../../../src/lib/components/map/DeckGLOverlay.svelte';

describe('DeckGLOverlay taps', () => {
	it('takes a tap that slips or rests a little as a click', () => {
		const map = { addControl() {}, removeControl() {}, on() {}, off() {}, once() {} };
		render(DeckGLOverlay, { map: map as never });

		expect(made).toHaveLength(1);
		expect(made[0].interleaved).toBe(true);
		expect(made[0].eventRecognizerOptions).toEqual({
			pan: { threshold: 9 },
			click: { time: 5000 }
		});
	});
});
