/**
 * The map behind the line ("Map"): the dark or bright style of the host the app's
 * map already uses, drawn once offscreen at output size. MapLibre is loaded on
 * first use and the map removed after the draw, with its WebGL context: phones
 * allow few.
 */
import type { StyleSpecification } from 'maplibre-gl';
import { DATA_CREDIT, MAP_CREDIT, MAP_STYLE_URL } from '$lib/publicConfig';
import { MAP_RATIO, type MapView, type PictureGround } from './model';

export { MAP_CREDIT };
/** The data's and the map's, joined as MapLibre joins the app's own. */
export const FULL_CREDIT = `${DATA_CREDIT} | ${MAP_CREDIT}`;

const STYLES: Record<PictureGround, string> = { night: 'dark', day: 'positron' };
const TIMEOUT_MS = 20_000;

export interface BasemapRequest {
	view: MapView;
	/** Output size, px. */
	width: number;
	height: number;
	ground: PictureGround;
	/** Place names are the only labels drawn, and only when this is on. */
	placeNames: boolean;
}

/** Labels in one calm ink: the styles' own are black by day and near unreadable by night. */
const LABEL: Record<PictureGround, string> = {
	night: 'hsl(0, 0%, 72%)', // theme-lint: map paint, not interface
	day: 'hsl(215, 8%, 32%)' // theme-lint: map paint, not interface
};

/**
 * The style without what competes with the line: of its labels only the places
 * (if asked for), so no road names, shields or symbols; no low-zoom relief.
 */
export function quietStyle(
	style: StyleSpecification,
	placeNames: boolean,
	ground: PictureGround
): StyleSpecification {
	return {
		...style,
		projection: { type: 'mercator' },
		layers: style.layers.flatMap<StyleSpecification['layers'][number]>((l) => {
			if (l.type === 'raster') return [];
			if (l.type !== 'symbol') return [l];
			if (!placeNames || l['source-layer'] !== 'place') return [];
			return [{ ...l, paint: { ...l.paint, 'text-color': LABEL[ground] } }];
		})
	};
}

/** The quiet style of a ground, as the picture and the review's map draw it. */
export async function quietMapStyle(
	ground: PictureGround,
	placeNames: boolean,
	signal: AbortSignal
): Promise<StyleSpecification> {
	const res = await fetch(new URL(STYLES[ground], MAP_STYLE_URL), { signal });
	if (!res.ok) throw new Error(`map style ${res.status}`);
	return quietStyle(await res.json(), placeNames, ground);
}

/**
 * The map as a canvas of the output size; null when it cannot be had: no answer,
 * a tile missing (a map with holes is no map), no WebGL, or given up on.
 */
export async function renderBasemap(
	req: BasemapRequest,
	signal: AbortSignal
): Promise<HTMLCanvasElement | null> {
	const ctl = new AbortController();
	const stop = () => ctl.abort();
	signal.addEventListener('abort', stop);
	const timer = setTimeout(stop, TIMEOUT_MS);
	const box = document.createElement('div');
	let map: import('maplibre-gl').Map | undefined;
	try {
		if (signal.aborted) return null;
		const [maplibregl, style] = await Promise.all([
			import('$lib/utils/mapWorker').then(() => import('maplibre-gl')),
			quietMapStyle(req.ground, req.placeNames, ctl.signal)
		]);
		if (ctl.signal.aborted) return null;

		const width = req.width / MAP_RATIO;
		const height = req.height / MAP_RATIO;
		// Out of sight but laid out: MapLibre takes its size from the element.
		box.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px`;
		box.setAttribute('aria-hidden', 'true');
		document.body.append(box);

		map = new maplibregl.Map({
			container: box,
			style,
			center: [req.view.lng, req.view.lat],
			zoom: req.view.zoom,
			pixelRatio: MAP_RATIO,
			interactive: false,
			attributionControl: false,
			// As on the app's map (mapInit.ts).
			zoomLevelsToOverscale: undefined,
			canvasContextAttributes: { preserveDrawingBuffer: true },
			fadeDuration: 0,
			trackResize: false
		});
		const made = map;
		await new Promise<void>((resolve, reject) => {
			made.once('idle', () => resolve());
			made.on('error', (e) => reject(e.error));
			ctl.signal.addEventListener('abort', () => reject(new Error('given up')));
		});

		const out = document.createElement('canvas');
		out.width = req.width;
		out.height = req.height;
		const ctx = out.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(made.getCanvas(), 0, 0, req.width, req.height);
		return out;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', stop);
		map?.remove();
		box.remove();
	}
}
