/**
 * The fog itself: a light, soft cover over the ground whose large swells drift,
 * open where the density of the fog's heatmap says that somebody has been.
 *
 * A MapLibre custom layer. It lies on the ground (pan, zoom, turn and tilt move it
 * with the map), and reads the heatmap's own density picture, which MapLibre keeps
 * on the layer (HeatmapStyleLayer.heatmapFbo) and draws before any visible layer.
 */
import type maplibregl from 'maplibre-gl';
import type { SelfFading } from '$lib/utils/fade';

export interface CoverLook {
	/** From one swell to the next, CSS px. */
	swell: number;
	/** Opacity of the closed fog, 0..1. */
	thick: number;
	/** Density at which it is open, 0..1. */
	clearAt: number;
	/** How far the edge follows the swells, CSS px. */
	edge: number;
	/** How much brighter the ground gets where it is open, on the dark map; 1 = twice. */
	lift: number;
}

/** Octaves of one sheet of swells. */
const OCTAVES = 5;

const VERTEX = `
attribute vec2 a_at;
uniform mat4 u_matrix;
uniform float u_reach;
varying vec2 v_at;
void main() {
	v_at = a_at * u_reach;
	gl_Position = u_matrix * vec4(v_at, 0.0, 1.0);
}`;

// theme-lint: data colour (the fog's two greys, the same on every map)
const FRAGMENT = `
precision highp float;
const vec3 LOW = vec3(0.29, 0.335, 0.40);
const vec3 HIGH = vec3(0.42, 0.47, 0.54);
uniform sampler2D u_density;
uniform vec2 u_size;
uniform float u_ratio;
uniform float u_seen;
uniform float u_down;
uniform float u_thick;
uniform float u_clear;
uniform float u_edge;
uniform float u_cell;
uniform float u_lift;
uniform float u_pass;
// Per octave: where the view's middle lies in its cells (whole and rest), then how px turn into cells, and its share.
uniform vec4 u_first[${OCTAVES}];
uniform vec4 u_second[${OCTAVES}];
uniform vec3 u_turn[${OCTAVES}];
varying vec2 v_at;

float hash(vec2 p) {
	vec3 q = fract(vec3(p.xyx) * 0.1031);
	q += dot(q, q.yzx + 33.33);
	return fract((q.x + q.y) * q.z);
}
float swell(vec2 whole, vec2 rest) {
	vec2 i = floor(rest);
	vec2 f = rest - i;
	i += whole;
	f = f * f * (3.0 - 2.0 * f);
	vec2 a = mod(i, 256.0);
	vec2 b = mod(i + 1.0, 256.0);
	return mix(mix(hash(a), hash(vec2(b.x, a.y)), f.x), mix(hash(vec2(a.x, b.y)), hash(b), f.x), f.y);
}
vec2 turned(vec3 t, vec2 at) {
	return vec2(t.x * at.x - t.y * at.y, t.y * at.x + t.x * at.y);
}
float first(vec2 at) {
	float sum = 0.0;
	for (int i = 0; i < ${OCTAVES}; i++) sum += u_turn[i].z * swell(u_first[i].xy, u_first[i].zw + turned(u_turn[i], at));
	return sum;
}
float second(vec2 at) {
	float sum = 0.0;
	for (int i = 0; i < ${OCTAVES}; i++) sum += u_turn[i].z * swell(u_second[i].xy, u_second[i].zw + turned(u_turn[i], at));
	return sum;
}

void main() {
	// Two sheets of swells drift over each other.
	float far = first(v_at);
	float n = second(1.7 * v_at + 1.5 * u_cell * far);
	// The edge follows the swells.
	vec2 uv = (gl_FragCoord.xy + u_edge * u_ratio * vec2(far - 0.5, n - 0.5)) / u_size;
	// Many fixes on one road add up, which makes the edge of their sum hard: their logarithm keeps it soft.
	float d = log(max(texture2D(u_density, uv).r, 0.0001));
	float open = u_seen * smoothstep(log(0.012), log(u_clear), d);
	if (u_pass < 0.5) {
		gl_FragColor = vec4(vec3(u_lift * open), 1.0);
		return;
	}
	float down = smoothstep(0.0, 0.5, u_down * 1.5 - n);
	float a = u_thick * down * (1.0 - open);
	gl_FragColor = vec4(mix(LOW, HIGH, smoothstep(0.25, 0.75, n)) * a, a);
}`;

/** World size at zoom 0, CSS px. */
const WORLD = 512;
/** Each octave is turned against the one before, or the lattice shows. */
const TURN = 0.6435;
/** An octave counts this part of the one below it. */
const FALL = 0.4;
/** CSS px a second, for the two sheets. */
const DRIFT = [
	[13, 5],
	[-4.6, 9.2]
];
/** The swells are so slow that more pictures a second show nothing. */
const FRAME_MS = 66;
const OPEN_MS = 900;
const DOWN_MS = 700;

const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * How much of the sum an octave holds, x octaves above the view's zoom: the lowest one comes and the
 * highest one goes with the zoom, so that nothing jumps when a whole level is passed.
 */
function share(x: number): number {
	if (x < 0) return ease(1 + x);
	return FALL ** x * ease(Math.min(1, OCTAVES - 1 - x));
}

/**
 * Where the view's middle (world coordinates, 0..1) lies in the cells of each octave of a sheet: whole
 * cells (mod 256) and the rest. In doubles: the card's floats lose the rest at a street's zoom.
 */
export function cells(
	[cx, cy]: number[],
	zoom: number,
	swell: number,
	scale: number,
	drift: number[]
): number[] {
	const out: number[] = [];
	for (let j = 0; j < OCTAVES; j++) {
		const o = Math.floor(zoom) + j;
		const size = (WORLD * 2 ** o * scale) / swell;
		const [x, y] = [(cx - drift[0]) * size, (cy - drift[1]) * size];
		const [c, s] = [Math.cos(o * TURN), Math.sin(o * TURN)];
		const [a, b] = [c * x - s * y, s * x + c * y];
		const [fa, fb] = [Math.floor(a), Math.floor(b)];
		out.push(((fa % 256) + 256) % 256, ((fb % 256) + 256) % 256, a - fa, b - fb);
	}
	return out;
}

/** Per octave: how CSS px turn into its cells, and its share of the sum. */
export function turns(zoom: number, swell: number): number[] {
	const octaves = Array.from({ length: OCTAVES }, (_, j) => Math.floor(zoom) + j);
	const shares = octaves.map((o) => share(o - zoom));
	const sum = shares.reduce((a, b) => a + b, 0);
	return octaves.flatMap((o, j) => {
		const k = 2 ** (o - zoom) / swell;
		return [k * Math.cos(o * TURN), k * Math.sin(o * TURN), shares[j] / sum];
	});
}

export interface Cover {
	readonly id: string;
	/** The heatmap layer whose density opens it; null: closed. */
	open(heatmap: string | null): void;
	look(l: CoverLook): void;
	/** Takes the layer off the map at once. */
	destroy(): void;
}

type Uniform = WebGLUniformLocation | null;
/** MapLibre's own, not in its types (3.6.2). */
interface Painter {
	options?: unknown;
	render?(style: unknown, options: unknown): void;
}
type Density = { colorAttachment?: { get(): WebGLTexture } };

export interface Ground {
	/** The layer the fog lies under; undefined: on top. */
	before?: string;
	/** Whether the map under it is the dark one, read at each picture: the look can change. */
	readonly onDark: boolean;
}

/** `atOnce`: it lies there from the first picture, else it comes down in swells. */
export function mountCover(
	map: maplibregl.Map,
	id: string,
	initial: { look: CoverLook; ground: Ground; atOnce: boolean }
): Cover {
	let { look } = initial;
	let heat: string | null = null;
	let openedAt = 0;
	/** How far down the fog is, 0..1: moves from `from` to `to` over `ms`. */
	let fall = {
		from: initial.atOnce ? 1 : 0,
		to: 1,
		at: performance.now(),
		ms: initial.atOnce ? 0 : DOWN_MS
	};
	const fallen = (now: number) =>
		fall.from + (fall.to - fall.from) * (fall.ms ? Math.min(1, (now - fall.at) / fall.ms) : 1);
	let gl: WebGLRenderingContext | null = null;
	let program: WebGLProgram | null = null;
	let quad: WebGLBuffer | null = null;
	const at = new Map<string, Uniform>();
	let timer: ReturnType<typeof setTimeout> | null = null;
	let last = performance.now();
	/** How far each sheet has drifted, in worlds. */
	const drifted = [
		[0, 0],
		[0, 0]
	];
	const still = matchMedia('(prefers-reduced-motion: reduce)');

	const u = (name: string): Uniform => {
		if (!at.has(name)) at.set(name, gl!.getUniformLocation(program!, name));
		return at.get(name)!;
	};
	const compile = (type: number, source: string) => {
		const s = gl!.createShader(type)!;
		gl!.shaderSource(s, source);
		gl!.compileShader(s);
		if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS))
			throw new Error(`fog: ${gl!.getShaderInfoLog(s)}`);
		return s;
	};

	/**
	 * One more picture of the same view with the swells moved on. Not triggerRepaint: MapLibre answers a
	 * picture that comes within 300 ms of its last label placement with full speed until those are over
	 * (Style._updatePlacement), which made 54 pictures a second of these 15. The density is that of the
	 * last picture, so it is not counted again. Both are MapLibre's private parts: without them the
	 * pictures come through triggerRepaint.
	 */
	function drift(): void {
		timer = null;
		const { painter, style } = map as unknown as { painter?: Painter; style: unknown };
		// Something still loads or moves: MapLibre draws by itself, and has to prepare its tiles first.
		if (map.isMoving() || !map.loaded() || !painter?.render || !painter.options)
			return map.triggerRepaint();
		const h = heat
			? (map.getLayer(heat) as unknown as { hasOffscreenPass?: () => boolean } | undefined)
			: undefined;
		if (h) h.hasOffscreenPass = () => false;
		painter.render(style, painter.options);
		if (h) delete h.hasOffscreenPass;
		// deck.gl's layers in the map forget the view on it.
		map.fire('render' as never);
	}

	const stop = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};

	const layer: SelfFading = {
		id,
		type: 'custom',
		renderingMode: '2d',
		fadeTo(opacity, ms) {
			const now = performance.now();
			fall = { from: fallen(now), to: opacity, at: now, ms };
			map.triggerRepaint();
		},
		onAdd(_map: maplibregl.Map, context: WebGLRenderingContext) {
			gl = context as WebGLRenderingContext;
			program = gl.createProgram()!;
			gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
			gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
			gl.bindAttribLocation(program, 0, 'a_at');
			gl.linkProgram(program);
			quad = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, quad);
			gl.bufferData(
				gl.ARRAY_BUFFER,
				new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
				gl.STATIC_DRAW
			);
		},
		onRemove() {
			stop();
			gl?.deleteProgram(program);
			gl?.deleteBuffer(quad);
			at.clear();
			gl = program = quad = null;
		},
		render(_gl: WebGLRenderingContext, matrix: unknown) {
			if (!gl || !program) return;
			const now = performance.now();
			const zoom = map.getZoom();
			const world = WORLD * 2 ** zoom;
			const dt = still.matches ? 0 : Math.min(0.25, (now - last) / 1000);
			last = now;
			for (const k of [0, 1]) for (const i of [0, 1]) drifted[k][i] += (DRIFT[k][i] * dt) / world;

			const { lng, lat } = map.getCenter();
			const cx = (lng + 180) / 360;
			const cy = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
			// The layer's own coordinates: CSS px on the ground from the view's middle. In doubles here, as the
			// card's floats are too coarse for the whole world at a street's zoom.
			const m = Array.from(matrix as number[]);
			const s = 1 / world;
			const local = new Float32Array(16);
			for (let r = 0; r < 4; r++) {
				local[r] = m[r] * s;
				local[4 + r] = m[4 + r] * s;
				local[8 + r] = m[8 + r] * s;
				local[12 + r] = m[r] * cx + m[4 + r] * cy + m[12 + r];
			}

			const canvas = map.getCanvas();
			const ratio = canvas.width / canvas.clientWidth;
			const fbo = heat
				? (map.getLayer(heat) as unknown as { heatmapFbo?: Density } | undefined)?.heatmapFbo
				: undefined;
			const density = fbo?.colorAttachment?.get() ?? null;
			if (density && !openedAt) openedAt = now;
			const seen = density ? ease(Math.min(1, (now - openedAt) / OPEN_MS)) : 0;
			const down = fallen(now);

			gl.useProgram(program);
			gl.uniformMatrix4fv(u('u_matrix'), false, local);
			gl.uniform1f(u('u_reach'), 6 * Math.hypot(canvas.clientWidth, canvas.clientHeight));
			gl.uniform2f(u('u_size'), canvas.width, canvas.height);
			gl.uniform1f(u('u_ratio'), ratio);
			gl.uniform1f(u('u_seen'), seen);
			gl.uniform1f(u('u_down'), down * 1.34);
			gl.uniform1f(u('u_thick'), look.thick);
			gl.uniform1f(u('u_clear'), look.clearAt);
			gl.uniform1f(u('u_edge'), look.edge);
			gl.uniform1f(u('u_cell'), look.swell);
			gl.uniform4fv(u('u_first'), cells([cx, cy], zoom, look.swell, 1, drifted[0]));
			gl.uniform4fv(u('u_second'), cells([cx, cy], zoom, look.swell, 1.7, drifted[1]));
			gl.uniform3fv(u('u_turn'), turns(zoom, look.swell));
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, density);
			gl.uniform1i(u('u_density'), 0);
			gl.bindBuffer(gl.ARRAY_BUFFER, quad);
			gl.enableVertexAttribArray(0);
			gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
			gl.disable(gl.DEPTH_TEST);
			gl.disable(gl.STENCIL_TEST);
			gl.enable(gl.BLEND);
			if (initial.ground.onDark && look.lift > 0 && seen > 0) {
				// Ground times (1 + lift): brighter in its own colours.
				gl.uniform1f(u('u_pass'), 0);
				gl.uniform1f(u('u_lift'), look.lift * down);
				gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE, gl.ZERO, gl.ONE);
				gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			}
			gl.uniform1f(u('u_pass'), 1);
			gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

			// A fade runs at full speed, also with reduced motion: that asks for no drift.
			if (now - fall.at < fall.ms || (density && seen < 1)) map.triggerRepaint();
			else if (!timer && down > 0 && !still.matches && !document.hidden)
				timer = setTimeout(drift, FRAME_MS);
		}
	};
	// No drift for a hidden page or for reduced motion; the one picture drawn here starts it again.
	const wake = () => {
		stop();
		if (!document.hidden) map.triggerRepaint();
	};
	document.addEventListener('visibilitychange', wake);
	still.addEventListener('change', wake);
	map.addLayer(layer, initial.ground.before);

	return {
		id,
		open(h) {
			if (h === heat) return;
			if (!heat || !h) openedAt = 0;
			heat = h;
			map.triggerRepaint();
		},
		look(l) {
			look = l;
			map.triggerRepaint();
		},
		destroy() {
			document.removeEventListener('visibilitychange', wake);
			still.removeEventListener('change', wake);
			if (map.getLayer(id)) map.removeLayer(id);
		}
	};
}
