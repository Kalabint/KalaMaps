/**
 * One-point map markers shared by the map pages (DeckGLOverlay ScatterplotLayer
 * configs).
 */

/**
 * hover: white; its 11 px sit under the cursor's 13 so both read when they coincide.
 * cursor: amber, not the old [255,70,70], which was the live path's own [255,80,80];
 * 13 px against a path capped at 10 px wide.
 * point: a clicked fix on the track, small and thin-ringed.
 * origin: where a Travel-time flood starts; red, as its pin was.
 */
const STYLES = {
	hover: { fill: [255, 255, 255, 255], px: 11, ring: 3 },
	cursor: { fill: [255, 196, 0, 255], px: 13, ring: 3 },
	point: { fill: [255, 255, 255, 255], px: 6, ring: 1.5 },
	origin: { fill: [255, 68, 68, 255], px: 8, ring: 2 }
} as const;

/** The track line's own vertices sit at z=1; a marker at ground level loses the depth test to it. */
const MARKER_Z = 2;

export function markerLayer(
	id: string,
	at: [number, number] | number[],
	style: keyof typeof STYLES
): Record<string, unknown> {
	const s = STYLES[style];
	return {
		id,
		type: 'ScatterplotLayer',
		data: [{ position: [at[0], at[1], MARKER_Z] }],
		getPosition: (d: { position: [number, number, number] }) => d.position,
		getFillColor: s.fill,
		getLineColor: [20, 20, 20, 255],
		lineWidthMinPixels: s.ring,
		stroked: true,
		radiusMinPixels: s.px,
		radiusMaxPixels: s.px,
		pickable: false
	};
}
