// The maps on the page, for what has to reach them without each page passing
// them on (the comments' screenshot). A removed map takes itself out.
import type { Map } from 'maplibre-gl';

export const liveMaps = new Set<Map>();

export function registerMap(map: Map): void {
	liveMaps.add(map);
	map.once('remove', () => liveMaps.delete(map));
}
