import type { PageServerLoad } from './$types';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

/** The zoom ranges of the track's tiers, for the map's loader (trackLod). */
export const load: PageServerLoad = async () => ({ layerConfig: await getLayerConfig() });
