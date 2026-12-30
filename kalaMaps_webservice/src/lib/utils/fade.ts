/**
 * The one fade: its duration, its ramp, and the adapter each consumer needs.
 * Appearing fades in, disappearing fades out and is removed after the fade.
 * A map that goes away takes its layers at once: teardown never waits for a fade.
 *  - fadeAlpha: the ramp, for a shader uniform (tileFade.ts's TileFadeExtension).
 *  - stackedAlpha: the ramp on top of it for points that lie on each other (the track cloud).
 *  - MapLibre layers, by their paint opacity under MapLibre's own transition:
 *      fadePaint / addFaded: added hidden, then fading in (the darkening, the heat raster);
 *      fadeTo: an existing layer's opacity to a value over the fade;
 *      layerScope: one owner's layers, faded out together and back (MapWorkspace's tools).
 *      A custom layer has no paint and fades itself (SelfFading).
 *  - deck layers: deckFader, an opacity factor per layer id (DeckGLOverlay).
 */
import type * as maplibregl from 'maplibre-gl';

export const FADE = { ms: 400 };

/**
 * The longest a new period or device set keeps the old picture up until it is whole (track points
 * and fog of war alike); then both go over to tile by tile.
 */
export const VIEW_CAP_MS = 8000;

/** Opacity factor 0..1 for a fade that began age ms ago. */
export function fadeAlpha(age: number): number {
	return Math.min(1, Math.max(0, age / FADE.ms));
}

/** The smallest whole power at which no frame takes much more than the next, from street zoom to three levels out. */
const STACK_EXPONENT = 2;

/**
 * The drawn alpha of a fade for points that lie on top of each other: n of alpha a cover
 * 1 - (1 - a)^n, so a linear alpha leaves much of the coverage to the last frames of a fade-out.
 * A power, so a fade turned round stays continuous.
 */
export function stackedAlpha(alpha: number): number {
	return alpha ** STACK_EXPONENT;
}

/** Paint that hides a layer and sets how its opacity property moves later: over ms (default FADE.ms; 0 = at once). */
export function fadePaint(opacity: string, ms: number = FADE.ms): Record<string, unknown> {
	return { [`${opacity}-transition`]: { duration: ms }, [opacity]: 0 };
}

/**
 * A map's paint and layout by name. MapLibre types each property's name and value; ours are
 * worked out at run time.
 */
export interface PaintMap {
	getPaintProperty(id: string, name: string): unknown;
	setPaintProperty(id: string, name: string, value: unknown, options?: object): unknown;
}

type FadeMap = Pick<maplibregl.Map, 'addLayer'> & Pick<PaintMap, 'setPaintProperty'>;

/** Adds the layer at opacity 0 and sets its target, which MapLibre's paint transition then fades in. */
export function addFaded(
	m: FadeMap,
	spec: maplibregl.LayerSpecification,
	opacity: string,
	target: number,
	before?: string
): void {
	m.addLayer(
		{
			...spec,
			paint: { ...(spec as { paint?: object }).paint, ...fadePaint(opacity) }
		} as maplibregl.LayerSpecification,
		before
	);
	m.setPaintProperty(spec.id, opacity, target);
}

export type LayerMap = Pick<maplibregl.Map, 'getLayer'> & PaintMap;

/**
 * The paint property that carries a layer's opacity: `${type}-opacity`
 * (background, raster, heatmap, fill, line, circle, fill-extrusion), a symbol layer's text-opacity;
 * null without the layer.
 */
export function opacityOf(m: Pick<LayerMap, 'getLayer'>, id: string): string | null {
	const type = m.getLayer(id)?.type;
	// A symbol layer has no symbol-opacity; ours carry text alone.
	// A custom layer draws itself and has no paint.
	if (type === ('custom' as string)) return null;
	return type ? `${type === 'symbol' ? 'text' : type}-opacity` : null;
}

/** Moves a layer's opacity to value over ms, from what is drawn now (MapLibre's paint transition). */
export function fadeTo(m: LayerMap, id: string, value: unknown, ms: number = FADE.ms): void {
	const p = opacityOf(m, id);
	if (!p) return;
	m.setPaintProperty(id, `${p}-transition`, { duration: ms, delay: 0 });
	m.setPaintProperty(id, p, value);
}

/** A custom layer that says how it fades: its opacity, 0..1 of its own, moves there over ms. */
export type SelfFading = maplibregl.CustomLayerInterface & {
	fadeTo?(opacity: number, ms: number): void;
};

export interface LayerScope<M> {
	/** The map as the owner uses it: the same map, which records the layers the owner adds. */
	readonly map: M;
	/**
	 * Fades the owner's layers out; done runs when the fade has ended. Until then a
	 * layer the owner adds stays hidden, and an opacity it sets is kept for back().
	 */
	out(done: () => void): void;
	/** Reverses out(): each layer back to the opacity its owner last gave it, over FADE.ms. */
	back(): void;
	/** Drops a pending out() without running done (the map is going). */
	cancel(): void;
}

type ScopeMap = LayerMap & Pick<maplibregl.Map, 'addLayer' | 'removeLayer'>;

/** One owner's MapLibre layers, faded out together and back (MapWorkspace's tools). */
export function layerScope<M extends ScopeMap>(m: M): LayerScope<M> {
	const ids = new Set<string>();
	const selfFading = new Map<string, SelfFading>();
	/** While fading out: each layer's opacity to go back to. */
	let held: Map<string, unknown> | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const hide = (id: string, ms: number) => {
		if (held) selfFading.get(id)?.fadeTo?.(0, ms);
		const p = opacityOf(m, id);
		if (!p || !held) return;
		const v = m.getPaintProperty(id, p) ?? 1;
		held.set(id, v);
		// A layer already at 0 (a source swap's hidden one) is left as its owner set it.
		if (v !== 0) fadeTo(m, id, 0, ms);
	};
	const map: M = new Proxy(m, {
		get(t, k) {
			if (k === 'addLayer')
				return (spec: maplibregl.LayerSpecification, before?: string) => {
					t.addLayer(spec, before);
					ids.add(spec.id);
					if ((spec.type as string) === 'custom')
						selfFading.set(spec.id, spec as unknown as SelfFading);
					hide(spec.id, 0);
					return map;
				};
			if (k === 'removeLayer')
				return (id: string) => {
					ids.delete(id);
					selfFading.delete(id);
					held?.delete(id);
					t.removeLayer(id);
					return map;
				};
			if (k === 'setPaintProperty')
				return (id: string, p: string, v: unknown, o?: object) => {
					if (held?.has(id) && p === opacityOf(t, id)) held.set(id, v);
					else t.setPaintProperty(id, p, v, o);
					return map;
				};
			const v = Reflect.get(t, k, t);
			return typeof v === 'function' ? v.bind(t) : v;
		}
	});
	const stop = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};
	return {
		map,
		out(done) {
			if (held) return;
			held = new Map();
			for (const id of ids) hide(id, FADE.ms);
			timer = setTimeout(() => {
				timer = null;
				done();
			}, FADE.ms);
		},
		back() {
			if (!held) return;
			stop();
			const h = held;
			held = null;
			for (const layer of selfFading.values()) layer.fadeTo?.(1, FADE.ms);
			for (const [id, v] of h) {
				const p = opacityOf(m, id);
				if (p && m.getPaintProperty(id, p) !== v) fadeTo(m, id, v);
			}
		},
		cancel() {
			stop();
			held = null;
		}
	};
}

/** A deck layer config as DeckGLOverlay takes it: an id, and `visible` false to hide it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DeckConfig = { id: string; visible?: boolean } & Record<string, any>;

export interface DeckFrame {
	/** In draw order: each config with its opacity factor; `leaving` ones answer no pointer. */
	layers: { config: DeckConfig; alpha: number; leaving: boolean }[];
	/** A fade is under way: draw again next frame. */
	running: boolean;
	/** A layer has just appeared: call begin() on the frame after the one that first draws it. */
	waiting: boolean;
}

export interface DeckFader {
	frame(configs: DeckConfig[], now: number): DeckFrame;
	/** Starts the fade-ins that were waiting for their first draw. */
	begin(now: number): void;
}

interface DeckFade {
	dir: 1 | -1;
	/** null: appeared, not drawn yet (alpha 0). */
	start: number | null;
	/** Fading out: the config it was last shown with. */
	config?: DeckConfig;
}

/**
 * Deck layers by id: one that appears in the list (or turns visible) fades in,
 * one that leaves it (or turns invisible) fades out in its place in the order,
 * with its last config, then goes. A fade turned round continues from where it
 * is, so quick on/off leaves one layer, never two. The fade-in starts on the
 * frame after the layer's first draw (begin), as the track cloud's tile fade
 * does: that first frame uploads the buffers and can outlast the fade.
 */
export function deckFader(): DeckFader {
	const fades = new Map<string, DeckFade>();
	/** The shown configs of the last list, by id. */
	let last = new Map<string, DeckConfig>();
	/** The ids drawn last frame, in order. */
	let order: string[] = [];
	const alphaOf = (f: DeckFade, now: number) =>
		f.start === null ? 0 : f.dir > 0 ? fadeAlpha(now - f.start) : 1 - fadeAlpha(now - f.start);

	return {
		begin(now) {
			for (const f of fades.values()) if (f.start === null) f.start = now;
		},
		frame(all, now) {
			const configs = all.filter((c) => c?.id);
			const shown = new Map<string, DeckConfig>();
			for (const c of configs) if (c.visible !== false) shown.set(c.id, c);
			for (const id of shown.keys()) {
				if (last.has(id)) continue;
				const f = fades.get(id);
				fades.set(id, { dir: 1, start: f ? now - alphaOf(f, now) * FADE.ms : null });
			}
			for (const [id, c] of last) {
				if (shown.has(id)) continue;
				const f = fades.get(id);
				const a = f ? alphaOf(f, now) : 1;
				if (a > 0) fades.set(id, { dir: -1, start: now - (1 - a) * FADE.ms, config: c });
				else fades.delete(id);
			}
			last = shown;
			for (const [id, f] of fades) {
				const a = alphaOf(f, now);
				if (f.start !== null && (f.dir > 0 ? a >= 1 : a <= 0)) fades.delete(id);
			}

			// The list as given (a hidden layer still fading out is drawn in its own
			// place); a layer gone from it goes back in after the one it followed.
			const ids = configs.map((c) => c.id);
			let at = -1;
			for (const id of order) {
				const i = ids.indexOf(id);
				if (i >= 0) at = i;
				else if (fades.get(id)?.dir === -1) ids.splice(++at, 0, id);
			}
			const byId = new Map(configs.map((c) => [c.id, c]));
			const layers = ids.map((id) => {
				const f = fades.get(id);
				const leaving = f?.dir === -1;
				return {
					config: leaving ? f.config! : byId.get(id)!,
					alpha: f ? alphaOf(f, now) : 1,
					leaving
				};
			});
			order = ids;
			let running = false;
			let waiting = false;
			for (const f of fades.values()) {
				if (f.start === null) waiting = true;
				else running = true;
			}
			return { layers, running, waiting };
		}
	};
}
