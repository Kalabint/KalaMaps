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
	{ maxZoom: 3, resolution: 2, snapZ: -1 },
	{ maxZoom: 5, resolution: 4, snapZ: 3 },
	{ maxZoom: 8, resolution: 6, snapZ: 5 },
	{ maxZoom: 11, resolution: 8, snapZ: 8 },
	{ maxZoom: 14, resolution: 10, snapZ: 11 },
	{ maxZoom: 99, resolution: 12, snapZ: 14 }
];

export function zoomToResolution(z: number): number {
	return RESOLUTION_BREAKPOINTS.find((b) => z < b.maxZoom)?.resolution ?? 12;
}
