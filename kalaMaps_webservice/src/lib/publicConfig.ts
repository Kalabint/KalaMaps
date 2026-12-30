export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

/** Stands before the map's own credits, in the app and on its pictures. */
export const DATA_CREDIT = 'Data provided by KalaMaps';

/**
 * The map host's credit, shown as HTML on the app's map: its words and links as the
 * host asks for them. MapLibre writes it into the page uncleaned, so it is ours and
 * never the host's answer.
 */
export const MAP_ATTRIBUTION =
	'<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

/** The same credit as plain text; the licences' condition for every picture of the map. */
export const MAP_CREDIT = '© OpenStreetMap · © OpenMapTiles · OpenFreeMap';
