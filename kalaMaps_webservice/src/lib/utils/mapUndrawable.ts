/**
 * A browser that cannot draw the map: no WebGL 2 context (createKalaMap), or one
 * that refuses every shader. The second happens without a lost-context event and
 * with an empty log, so all there is to see is MapLibre throwing in each frame.
 */
import type * as maplibregl from 'maplibre-gl';

export type Undrawable = {
	cause: 'webgl' | 'shader';
	/** One line to copy into a report: the browser's message and the renderer. */
	report: string;
};

/** MapLibre's Program errors. Other parts' shader errors are worded differently. */
const SHADER = /^(Could not compile (fragment|vertex) shader|Program failed to link):/;

/** What a failed `new maplibregl.Map` says of itself. */
export function noWebgl(error: unknown): Undrawable {
	const e = error as { statusMessage?: string; message?: string };
	// MapLibre's own message is a paragraph: its first sentence says it.
	const message = e?.statusMessage || String(e?.message ?? error).split('. ')[0];
	return { cause: 'webgl', report: message };
}

/** Read while the context works: after a graphics crash it may not answer. */
function rendererOf(gl: WebGL2RenderingContext): string {
	const info = gl.getExtension('WEBGL_debug_renderer_info');
	return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
}

/**
 * Calls `fail` once when a frame of `map` throws a shader error, and draws no
 * frame of it after that. The error is uncaught and no `error` event of the map,
 * so the frame itself is wrapped: `_render` is what both MapLibre's scheduled
 * frames and `redraw()` call.
 */
export function watchDrawing(map: maplibregl.Map, fail: (u: Undrawable) => void): void {
	const frames = map as unknown as { _render?: (t: number) => unknown };
	const render = frames._render;
	if (typeof render !== 'function') return;
	const gl = map.getCanvas().getContext('webgl2');
	const renderer = gl ? rendererOf(gl) : '';
	let failed = false;
	frames._render = function (this: unknown, t: number) {
		if (failed) return map;
		try {
			return render.call(this, t);
		} catch (e) {
			const message = e instanceof Error ? e.message : '';
			// A lost context fails shaders too: the map is made again once it is back.
			if (!SHADER.test(message) || gl?.isContextLost()) throw e;
			failed = true;
			const said = message.replace(/:\s*$/, '');
			fail({ cause: 'shader', report: renderer ? `${said} · ${renderer}` : said });
			return map;
		}
	};
}
