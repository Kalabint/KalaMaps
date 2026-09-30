/**
 * One-point map markers shared by the map pages (DeckGLOverlay ScatterplotLayer
 * configs).
 */

/**
 * hover: white; its 11 px sit under the cursor's 13 so both read when they coincide.
 * cursor: amber, not the old [255,70,70], which was the live path's own [255,80,80];
 * 13 px against a path capped at 10 px wide.
 */
const STYLES = {
	hover: { fill: [255, 255, 255, 255], px: 11 },
	cursor: { fill: [255, 196, 0, 255], px: 13 }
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
		lineWidthMinPixels: 3,
		stroked: true,
		radiusMinPixels: s.px,
		radiusMaxPixels: s.px,
		pickable: false
	};
}
