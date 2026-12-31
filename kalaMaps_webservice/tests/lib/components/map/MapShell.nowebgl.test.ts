import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

// As MapLibre does where the browser gives no WebGL context.
vi.mock('maplibre-gl', () => ({
	setWorkerUrl: () => {},
	Map: class {
			constructor() {
				throw new Error('Failed to initialize WebGL');
			}
		},
}));

import MapShell from '$lib/components/map/MapShell.svelte';

describe('MapShell without WebGL', () => {
	it('mounts, so the page around it runs its own mount work', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const onmapready = vi.fn();
		render(MapShell, {
			initialViewState: { longitude: 8, latitude: 47, zoom: 6 },
			onmapready
		});
		await tick();
		expect(onmapready).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith('[map] not made', expect.any(Error));
		expect(error).toHaveBeenCalledWith('[map] not drawn: Failed to initialize WebGL');
		expect(screen.getByRole('alert').textContent).toContain('needs WebGL 2');
		expect(screen.getByRole('alert').textContent).toContain('Failed to initialize WebGL');
		error.mockRestore();
	});
});
