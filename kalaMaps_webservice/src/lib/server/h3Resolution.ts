/**
 * Single source of truth for H3 resolution bands.
 *
 * Both the h3-cells tile endpoint and the h3-resolution-config endpoint import
 * from here.  The frontend fetches the config endpoint once and derives the same
 * snap logic client-side — no duplicated constants that can drift.
 */

export interface ResolutionBreakpoint {
	/** Exclusive upper bound: z < maxZoom → this band applies. */
	maxZoom: number;
	/** H3 resolution returned for this zoom band. */
	resolution: number;
	/**
	 * Canonical (lowest) zoom level in this band.
	 * All tiles at higher z values within the same band snap down to this zoom
	 * before building the tile URL, collapsing 4× redundant requests to 1.
	 * -1 means no snapping (band is already coarse enough).
	 */
	snapZ: number;
}

export const RESOLUTION_BREAKPOINTS: ResolutionBreakpoint[] = [
	// Shifted one zoom DOWN: finest hexes resolve one z-level SOONER and each
	// finer res persists one level further out when zooming out. Cost: the low end of each
	// band enumerates ~4x more cells — measured worst case res 12 on a z13 Zurich tile: 37k
	// cells, ~1.5 s cold. A SECOND level (~150k/tile) would blow the tile budget; don't.
	{ maxZoom: 2, resolution: 2, snapZ: -1 },
	{ maxZoom: 4, resolution: 4, snapZ: 2 },
	{ maxZoom: 7, resolution: 6, snapZ: 4 },
	{ maxZoom: 10, resolution: 8, snapZ: 7 },
	{ maxZoom: 13, resolution: 10, snapZ: 10 },
	{ maxZoom: 99, resolution: 12, snapZ: 13 }
];

export function zoomToResolution(z: number): number {
	return RESOLUTION_BREAKPOINTS.find((b) => z < b.maxZoom)?.resolution ?? 12;
}
