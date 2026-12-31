// A browser that makes the context and refuses the shaders: MapLibre throws in
// each frame. The card says so, and the map goes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

type FakeMap = {
	error: string | null;
	lost: boolean;
	drawn: number;
	removed: boolean;
	redraw: () => void;
	emit: (type: string) => void;
};
const made = vi.hoisted(() => ({ maps: [] as FakeMap[] }));
vi.mock('$app/navigation', () => ({ beforeNavigate() {} }));
vi.mock('$lib/utils/mapInit', () => ({
	createKalaMap: () => {
		const on: Record<string, (() => void)[]> = {};
		const gl = {
			RENDERER: 1,
			isContextLost: () => map.lost,
			getExtension: () => null,
			getParameter: () => 'Test Renderer'
		};
		// Not a plain object: $state would proxy it, and the shell compares maps.
		const map = Object.assign(Object.create({}), {
			error: null as string | null,
			lost: false,
			drawn: 0,
			removed: false,
			_render() {
				if (map.error) throw new Error(map.error);
				map.drawn++;
			},
			redraw: () => map._render(),
			getCanvas: () => ({ getContext: () => gl }),
			on: (type: string, f: () => void) => (on[type] ??= []).push(f),
			off() {},
			once() {},
			emit: (type: string) => on[type]?.forEach((f) => f()),
			remove: () => (map.removed = true),
			resize() {},
			getCenter: () => ({ lng: 8, lat: 47 }),
			getZoom: () => 10,
			getPitch: () => 0,
			getBearing: () => 0,
			getLayer: () => undefined
		});
		made.maps.push(map);
		return map;
	}
}));

import MapShell from '$lib/components/map/MapShell.svelte';

const REFUSED = 'Could not compile fragment shader: ';
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	made.maps.length = 0;
	error = vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
});
afterEach(() => {
	error.mockRestore();
	vi.unstubAllGlobals();
});

async function open() {
	const cleanup = vi.fn();
	const view = render(MapShell, {
		initialViewState: { longitude: 8, latitude: 47, zoom: 10 },
		onmapready: () => cleanup
	});
	await tick();
	return { ...view, cleanup, map: made.maps.at(-1)! };
}

describe('a map whose shaders are refused', () => {
	it.each([
		REFUSED,
		'Could not compile vertex shader: ',
		'Program failed to link: '
	])('says so once and takes the map away: %s', async (message) => {
		const { map, cleanup } = await open();
		map.error = message;
		map.redraw();
		await tick();
		const card = screen.getByRole('alert');
		expect(card.textContent).toContain('graphics stopped working');
		expect(card.closest('.page-container')).toHaveClass('undrawn');
		expect(card.textContent).toContain(`${message.slice(0, -2)} · Test Renderer`);
		map.redraw();
		await vi.waitFor(() => expect(map.removed).toBe(true));
		expect(cleanup).toHaveBeenCalledOnce();
		expect(screen.getByRole('alert')).toBe(card);
		expect(error).toHaveBeenCalledExactlyOnceWith(
			`[map] not drawn: ${message.slice(0, -2)} · Test Renderer`
		);
		expect(made.maps).toHaveLength(1);
	});

	it('shows nothing while the context is lost, nor on the map made again', async () => {
		const { map } = await open();
		map.lost = true;
		map.error = REFUSED;
		expect(() => map.redraw()).toThrow(REFUSED);
		await tick();
		expect(screen.queryByRole('alert')).toBeNull();
		map.emit('webglcontextrestored');
		await vi.waitFor(() => expect(made.maps).toHaveLength(2));
		made.maps[1].redraw();
		expect(made.maps[1].drawn).toBe(1);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('leaves other errors alone', async () => {
		const { map } = await open();
		map.error = 'fog: could not compile its shader';
		expect(() => map.redraw()).toThrow('fog');
		// Kept from jsdom, which would report it as the run's own uncaught error.
		const unrelated = new ErrorEvent('error', { message: REFUSED, cancelable: true });
		window.addEventListener('error', (e) => e.preventDefault(), { once: true });
		window.dispatchEvent(unrelated);
		await tick();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(map.removed).toBe(false);
	});

	it('takes the card with it: the next map that draws has none', async () => {
		const first = await open();
		first.map.error = REFUSED;
		first.map.redraw();
		await tick();
		first.unmount();
		const next = await open();
		next.map.redraw();
		await tick();
		expect(next.map.drawn).toBe(1);
		expect(screen.queryByRole('alert')).toBeNull();
	});
});

describe('the installed MapLibre', () => {
	it('draws its frames through the _render the shell wraps', async () => {
		const { Map } = await vi.importActual<typeof import('maplibre-gl')>('maplibre-gl');
		const _render = vi.fn();
		const map = { style: {}, _frameRequest: null, _render };
		(Map.prototype.redraw as (this: unknown) => void).call(map);
		expect(_render).toHaveBeenCalledOnce();
		expect(String(Map.prototype.triggerRepaint)).toContain('this._render(');
	});
});
