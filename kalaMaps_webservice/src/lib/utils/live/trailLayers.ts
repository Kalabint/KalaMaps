/** The live trails as the map draws them: per device the driven line and its chevrons. */
import type { TrailFix } from '$lib/stores/shared';
import { drivenSegments, drivenTrailLayers } from '$lib/utils/trackLine';

type Layers = ReturnType<typeof drivenTrailLayers>;

// Held by array: a device's is replaced only when its fixes change, so a fix of one
// device builds no other's line again.
const built = new WeakMap<readonly TrailFix[], Layers>();

function layersOf(key: string, fixes: readonly TrailFix[]): Layers {
	let layers = built.get(fixes);
	if (!layers)
		built.set(fixes, (layers = drivenTrailLayers(`live-trail-${key}`, drivenSegments(fixes))));
	return layers;
}

/**
 * The followed device's line is drawn on top, from `passed` (its fixes up to where
 * the vehicle is); without `passed` it is left out.
 */
export function liveTrailLayers(
	trails: Readonly<Record<string, readonly TrailFix[]>>,
	followed: string | null,
	passed?: readonly TrailFix[]
): Layers {
	const others = Object.entries(trails).flatMap(([key, fixes]) =>
		key === followed ? [] : layersOf(key, fixes)
	);
	return followed !== null && passed ? [...others, ...layersOf(followed, passed)] : others;
}
