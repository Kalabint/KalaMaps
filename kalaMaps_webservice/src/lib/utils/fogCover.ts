/**
 * The fog itself: a light, soft cover over the ground, open where the density of the fog's heatmap
 * says that somebody has been. It has depth and lies still (fogVolume.ts) where the device draws that
 * smoothly (fogPace.ts); else it is flat and its large swells drift.
 *
 * A MapLibre custom layer. It lies on the ground (pan, zoom, turn and tilt move it
 * with the map), and reads the heatmap's own density picture, which MapLibre keeps
 * on the layer (HeatmapStyleLayer.heatmapFbos) and draws before any visible layer.
 *
 * The opening does not follow that picture at once: tiles of a new zoom level arrive late and replace
 * their parent all together. A second picture of the same size follows it over TAU_MS, carried from
 * the last view to this one on the ground.
 */
import type * as maplibregl from 'maplibre-gl';
import { FADE, type SelfFading } from '$lib/utils/fade';
import { createPace, rememberedSlow } from '$lib/utils/fogPace';
import { createDeep, FINE, type Deep, type Frame } from '$lib/utils/fogVolume';

export interface CoverLook {
	/** [zoom, radius px] stops of the brush, interpolated exponentially (base 2) between them. */
	radius: [number, number][];
	/** From one swell to the next, CSS px. */
	swell: number;
	/** Opacity of the closed fog, 0..1. */
	thick: number;
	/** Density at which it is open, 0..1. */
	clearAt: number;
	/** How far the edge follows the swells, CSS px; less where the brush is narrow (EDGE_OF_RADIUS). */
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

/** Density at which the opening starts. */
const FROM = 0.012;

/**
 * How far the density has opened the fog, 0..1, before its S-curve. Many fixes on one road add up,
 * which makes the edge of their sum hard: their logarithm keeps it soft.
 */
const LEVEL = `
uniform float u_clear;
float level(float density) {
	float from = log(${FROM});
	return clamp((log(max(density, 0.0001)) - from) / (log(u_clear) - from), 0.0, 1.0);
}`;

/** The same ground, with where the last picture showed it. */
const EASE_VERTEX = `
attribute vec2 a_at;
uniform mat4 u_matrix;
uniform mat4 u_back;
uniform float u_reach;
varying vec4 v_was;
void main() {
	vec4 at = vec4(a_at * u_reach, 0.0, 1.0);
	v_was = u_back * at;
	gl_Position = u_matrix * at;
}`;

/** One step of the easing: from the last picture towards today's density by u_k. */
const EASE_FRAGMENT = `
precision highp float;
uniform sampler2D u_density;
uniform sampler2D u_old;
uniform vec2 u_size;
uniform float u_k;
varying vec4 v_was;
${LEVEL}
void main() {
	float now = level(texture2D(u_density, gl_FragCoord.xy / u_size).r);
	vec2 was = v_was.xy / v_was.w * 0.5 + 0.5;
	// Ground the last picture did not show has nothing to ease from.
	if (v_was.w > 0.0 && was == clamp(was, 0.0, 1.0)) {
		float old = texture2D(u_old, was).r;
		// The last steps are below what a half float holds.
		now = mix(old, now, u_k > 0.0 && abs(now - old) < 0.004 ? 1.0 : u_k);
	}
	gl_FragColor = vec4(now, 0.0, 0.0, 1.0);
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
uniform float u_eased;
uniform float u_edge;
uniform float u_cell;
uniform float u_lift;
uniform float u_pass;
// Per octave: where the view's middle lies in its cells (whole and rest), then how px turn into cells, and its share.
uniform vec4 u_first[${OCTAVES}];
uniform vec4 u_second[${OCTAVES}];
uniform vec3 u_turn[${OCTAVES}];
varying vec2 v_at;
${LEVEL}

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
	// The lift alone, under the fog with depth: no swells to work out.
	if (u_pass < -0.5) {
		float t = texture2D(u_density, gl_FragCoord.xy / u_size).r;
		if (u_eased < 0.5) t = level(t);
		gl_FragColor = vec4(vec3(u_lift * u_seen * smoothstep(0.0, 1.0, t)), 1.0);
		return;
	}
	// Two sheets of swells drift over each other.
	float far = first(v_at);
	float n = second(1.7 * v_at + 1.5 * u_cell * far);
	// The edge follows the swells.
	vec2 uv = (gl_FragCoord.xy + u_edge * u_ratio * vec2(far - 0.5, n - 0.5)) / u_size;
	float t = texture2D(u_density, uv).r;
	if (u_eased < 0.5) t = level(t);
	float open = u_seen * smoothstep(0.0, 1.0, t);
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
/** Half open after as long as the track points take to half appear (fade.ts). */
const OPEN_MS = 600;
const DOWN_MS = 700;
/** The most of the brush's radius the edge may move, or the swells push the opening off a narrow road. */
const EDGE_OF_RADIUS = 0.65;
/** Time constant of the opening's easing, the track points' fade in (fade.ts): neither shows first. */
const TAU_MS = FADE.ms;
/** Pictures at full speed this long after the last change: what is left of it is under 1 %. */
const SETTLE_MS = 5 * TAU_MS;
/** A late picture takes no longer a step than this, or it would show as a jump. */
const STEP_MS = 100;

/** The brush's radius at a zoom, as MapLibre interpolates the stops. */
export function radiusAt(stops: CoverLook['radius'], zoom: number): number {
	const i = stops.findIndex(([z]) => z > zoom);
	if (i <= 0) return stops[i < 0 ? stops.length - 1 : 0][1];
	const [[z0, r0], [z1, r1]] = [stops[i - 1], stops[i]];
	return r0 + ((r1 - r0) * (2 ** (zoom - z0) - 1)) / (2 ** (z1 - z0) - 1);
}

/** How much of the way to the density a step of dt ms goes. */
export const followed = (dt: number): number => 1 - Math.exp(-Math.min(STEP_MS, dt) / TAU_MS);

/**
 * MapLibre's mercator matrix for the layer's coordinates: CSS px on the ground from the view's middle
 * (world coordinates) at `world` px a world. In doubles, as the card's floats are too coarse for the
 * whole world at a street's zoom. With the last picture's matrix and today's middle it tells where
 * that picture showed a point of today's.
 */
export function localMatrix(m: ArrayLike<number>, [cx, cy]: number[], world: number): Float32Array {
	const out = new Float32Array(16);
	for (let r = 0; r < 4; r++) {
		out[r] = m[r] / world;
		out[4 + r] = m[4 + r] / world;
		out[8 + r] = m[8 + r] / world;
		out[12 + r] = m[r] * cx + m[4 + r] * cy + m[12 + r];
	}
	return out;
}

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
/** MapLibre's own, not in its types. */
interface Painter {
	render(...args: unknown[]): void;
}
type Density = { colorAttachment?: { get(): WebGLTexture } };
type Format = { internal: number; type: number };
interface Picture {
	texture: WebGLTexture;
	buffer: WebGLFramebuffer;
}

/** The texture format of MapLibre's density picture; null where the card has no half float. */
function halfFloat(gl: WebGLRenderingContext): Format | null {
	if ('RGBA16F' in gl) {
		const two = gl as unknown as WebGL2RenderingContext;
		if (
			!two.getExtension('EXT_color_buffer_half_float') &&
			!two.getExtension('EXT_color_buffer_float')
		)
			return null;
		return { internal: two.RGBA16F, type: two.HALF_FLOAT };
	}
	const half = gl.getExtension('OES_texture_half_float');
	if (!half || !gl.getExtension('OES_texture_half_float_linear')) return null;
	return { internal: gl.RGBA, type: half.HALF_FLOAT_OES };
}

/** An empty picture to draw into and read from; null where the card refuses it. */
function picture(gl: WebGLRenderingContext, f: Format, w: number, h: number): Picture | null {
	const texture = gl.createTexture()!;
	gl.bindTexture(gl.TEXTURE_2D, texture);
	for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
		gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
	for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
		gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
	gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, w, h, 0, gl.RGBA, f.type, null);
	const buffer = gl.createFramebuffer()!;
	gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
	gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
	if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE)
		return { texture, buffer };
	gl.deleteTexture(texture);
	gl.deleteFramebuffer(buffer);
	return null;
}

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
	const at = new Map<WebGLProgram, Map<string, Uniform>>();
	let easing: WebGLProgram | null = null;
	let format: Format | null = null;
	/** The last eased picture is pictures[latest]; the other one takes the next. */
	let pictures: Picture[] = [];
	let size = [0, 0];
	let latest = 0;
	/** The matrix of the last eased picture; null: none to ease from. */
	let was: number[] | null = null;
	let easedAt = 0;
	/** The last change of the view or of the density. */
	let changed = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	/** The painter's render and what MapLibre last handed it, for drift(). */
	let painted: { render: Painter['render']; args: unknown[] } | null = null;
	let unwatch = () => {};
	const watchPainter = () => {
		const { painter } = map as unknown as { painter?: Painter };
		if (!painter?.render) return;
		const own = Object.hasOwn(painter, 'render') ? painter.render : null;
		const render = painter.render;
		const watched: Painter['render'] = function (this: Painter, ...args) {
			painted = { render, args };
			render.apply(this, args);
		};
		painter.render = watched;
		unwatch = () => {
			if (painter.render !== watched) return;
			if (own) painter.render = own;
			else delete (painter as Partial<Painter>).render;
			painted = null;
		};
	};
	let last = performance.now();
	/** How far each sheet has drifted, in worlds. */
	const drifted = [
		[0, 0],
		[0, 0]
	];
	const still = matchMedia('(prefers-reduced-motion: reduce)');
	/** The fog with depth; null where the flat one is drawn alone. */
	let deep: Deep | null = null;
	/** Whether it is wanted: not where the device is too slow for it or the card cannot. */
	let wanted = !rememberedSlow();
	/** Whether its rays are in this picture. */
	let rayed = false;
	/** Since when the flat fog takes its place: it comes up under it, then it fades; null: it does not. */
	let leaving: number | null = null;
	const pace = createPace();

	const u = (name: string, of: WebGLProgram = program!): Uniform => {
		let names = at.get(of);
		if (!names) at.set(of, (names = new Map()));
		if (!names.has(name)) names.set(name, gl!.getUniformLocation(of, name));
		return names.get(name)!;
	};
	const compile = (type: number, source: string) => {
		const s = gl!.createShader(type)!;
		gl!.shaderSource(s, source);
		gl!.compileShader(s);
		if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS))
			throw new Error(`fog: ${gl!.getShaderInfoLog(s)}`);
		return s;
	};
	const link = (vertex: string, fragment: string) => {
		const p = gl!.createProgram()!;
		gl!.attachShader(p, compile(gl!.VERTEX_SHADER, vertex));
		gl!.attachShader(p, compile(gl!.FRAGMENT_SHADER, fragment));
		gl!.bindAttribLocation(p, 0, 'a_at');
		gl!.linkProgram(p);
		return p;
	};
	const build = () => {
		program = link(VERTEX, FRAGMENT);
		deep = null;
		if (wanted) {
			try {
				deep = createDeep(gl!, OCTAVES, LEVEL, { link, u });
			} catch (e) {
				console.warn(e);
				wanted = false;
			}
		}
		format = halfFloat(gl!);
		easing = format ? link(EASE_VERTEX, EASE_FRAGMENT) : null;
		quad = gl!.createBuffer();
		gl!.bindBuffer(gl!.ARRAY_BUFFER, quad);
		gl!.bufferData(
			gl!.ARRAY_BUFFER,
			new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
			gl!.STATIC_DRAW
		);
	};
	const dropPictures = () => {
		for (const p of pictures) {
			gl?.deleteTexture(p.texture);
			gl?.deleteFramebuffer(p.buffer);
		}
		pictures = [];
		size = [0, 0];
		was = null;
	};
	/** A lost context takes everything with it; MapLibre does not add its custom layers again. */
	const lost = () => dropPictures();
	const restored = () => {
		if (!gl) return;
		at.clear();
		build();
		map.triggerRepaint();
	};
	const data = (e: { sourceId?: string }) => {
		if (heat && e.sourceId === heat) changed = performance.now();
	};

	/** The density of the heatmap's last pass. */
	const density = (): WebGLTexture | null => {
		// MapLibre keeps one picture for the whole view under this key.
		const fbo = heat
			? (
					map.getLayer(heat) as unknown as { heatmapFbos?: Map<string, Density> } | undefined
				)?.heatmapFbos?.get('big-fb')
			: undefined;
		return fbo?.colorAttachment?.get() ?? null;
	};
	/** The view's middle in world coordinates and the world's width in CSS px. */
	const view = () => {
		const { lng, lat } = map.getCenter();
		const cx = (lng + 180) / 360;
		const cy = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
		return { middle: [cx, cy], world: WORLD * 2 ** map.getZoom() };
	};
	const reach = () => {
		const canvas = map.getCanvas();
		return 6 * Math.hypot(canvas.clientWidth, canvas.clientHeight);
	};
	const ground = () => {
		gl!.bindBuffer(gl!.ARRAY_BUFFER, quad);
		gl!.enableVertexAttribArray(0);
		gl!.vertexAttribPointer(0, 2, gl!.FLOAT, false, 0, 0);
		gl!.disable(gl!.DEPTH_TEST);
		gl!.disable(gl!.STENCIL_TEST);
	};

	/**
	 * One step of the eased picture, the size of MapLibre's density picture. Run in the offscreen pass,
	 * after the heatmap's, as the heatmap lies before the cover.
	 */
	function follow(matrix: ArrayLike<number>): void {
		if (!gl || !easing || !format || !heat || still.matches) {
			was = null;
			return;
		}
		// A new layer has no density in its first picture: what is open stays.
		const today = density();
		if (!today && !was) return;
		const canvas = map.getCanvas();
		const [w, h] = [canvas.width, canvas.height].map((v) => Math.max(1, Math.floor(v / 4)));
		if (w !== size[0] || h !== size[1]) {
			dropPictures();
			const made = [picture(gl, format, w, h), picture(gl, format, w, h)];
			pictures = made.filter((p): p is Picture => p !== null);
			if (pictures.length < 2) {
				dropPictures();
				format = null;
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				return;
			}
			size = [w, h];
		}
		const now = performance.now();
		const m = Array.from(matrix);
		if (!was || was.some((v, i) => v !== m[i])) changed = now;
		const { middle, world } = view();

		gl.bindFramebuffer(gl.FRAMEBUFFER, pictures[1 - latest].buffer);
		gl.viewport(0, 0, w, h);
		gl.useProgram(easing);
		gl.uniformMatrix4fv(u('u_matrix', easing), false, localMatrix(m, middle, world));
		gl.uniformMatrix4fv(u('u_back', easing), false, localMatrix(was ?? m, middle, world));
		gl.uniform1f(u('u_reach', easing), reach());
		gl.uniform2f(u('u_size', easing), w, h);
		gl.uniform1f(u('u_clear', easing), look.clearAt);
		gl.uniform1f(u('u_k', easing), !today ? 0 : was ? followed(now - easedAt) : 1);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, pictures[latest].texture);
		gl.uniform1i(u('u_old', easing), 1);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, today);
		gl.uniform1i(u('u_density', easing), 0);
		ground();
		gl.disable(gl.BLEND);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, canvas.width, canvas.height);
		latest = 1 - latest;
		was = m;
		easedAt = now;
	}

	/**
	 * One more picture of the same view with the swells moved on. Not triggerRepaint: MapLibre answers a
	 * picture that comes within 300 ms of its last label placement with full speed until those are over
	 * (Style._updatePlacement), which made 54 pictures a second of these 15. The density is that of the
	 * last picture, so it is not counted again. Both are MapLibre's private parts: without them the
	 * pictures come through triggerRepaint.
	 */
	function drift(): void {
		timer = null;
		const { painter } = map as unknown as { painter?: Painter };
		// Something still loads or moves: MapLibre draws by itself, and has to prepare its tiles first.
		if (map.isMoving() || !map.loaded() || !painter || !painted) return map.triggerRepaint();
		const h = heat
			? (map.getLayer(heat) as unknown as { hasOffscreenPass?: () => boolean } | undefined)
			: undefined;
		if (h) h.hasOffscreenPass = () => false;
		painted.render.apply(painter, painted.args);
		if (h) delete h.hasOffscreenPass;
		// deck.gl's layers in the map forget the view on it.
		map.fire('render' as never);
	}

	const stop = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};

	const dropDeep = () => {
		deep?.destroy();
		deep = null;
		wanted = false;
		rayed = false;
		leaving = null;
	};
	/** What opens this picture, and how far it has: the eased density, else the heatmap's own. */
	function opening(now: number) {
		const today = density();
		const eased = was ? pictures[latest].texture : null;
		const shown = eased ?? today;
		if (today && !openedAt) openedAt = now;
		const seen = shown && openedAt ? ease(Math.min(1, (now - openedAt) / OPEN_MS)) : 0;
		return { eased, shown, seen };
	}
	/** What both fogs are told of a picture. */
	function tell(
		u: (name: string) => Uniform,
		{ eased, shown, seen }: ReturnType<typeof opening>,
		{ down, drift, fine }: { down: number; drift: number[][]; fine: number }
	): void {
		const canvas = map.getCanvas();
		const zoom = map.getZoom();
		const { middle } = view();
		gl!.uniform2f(u('u_size'), canvas.width, canvas.height);
		gl!.uniform1f(u('u_ratio'), canvas.width / canvas.clientWidth);
		gl!.uniform1f(u('u_seen'), seen);
		gl!.uniform1f(u('u_down'), down);
		gl!.uniform1f(u('u_thick'), look.thick);
		gl!.uniform1f(u('u_clear'), look.clearAt);
		gl!.uniform1f(u('u_eased'), eased ? 1 : 0);
		const edge = Math.min(look.edge, EDGE_OF_RADIUS * radiusAt(look.radius, zoom));
		gl!.uniform1f(u('u_edge'), edge);
		gl!.uniform4fv(u('u_first'), cells(middle, zoom, look.swell, 1, drift[0]));
		gl!.uniform4fv(u('u_second'), cells(middle, zoom, look.swell, fine, drift[1]));
		gl!.uniform3fv(u('u_turn'), turns(zoom, look.swell));
		gl!.activeTexture(gl!.TEXTURE0);
		gl!.bindTexture(gl!.TEXTURE_2D, shown);
		gl!.uniform1i(u('u_density'), 0);
	}
	/** The rays of this picture, and what it says of the device's pace. */
	function march(matrix: ArrayLike<number>): void {
		rayed = false;
		if (!gl || !deep) return;
		const now = performance.now();
		if (!map.isMoving()) pace.rest();
		else {
			if (pace.picture(now) === false) wanted = false;
			// MapLibre draws as the camera moves, so a slow drag would pass for a slow device: ask for
			// every picture until judged.
			if (pace.judging()) map.triggerRepaint();
		}
		const { middle, world } = view();
		const o = opening(now);
		const frame: Frame = {
			matrix: localMatrix(Array.from(matrix), middle, world),
			pitch: map.getPitch(),
			set: (u) =>
				tell(u, o, {
					down: fallen(now),
					drift: [
						[0, 0],
						[0, 0]
					],
					fine: FINE
				})
		};
		ground();
		const { width, height } = map.getCanvas();
		rayed = deep.prepare(frame, width, height);
		if (!rayed) dropDeep();
	}
	/** A device too slow changes to the flat fog once, as a movement ends. */
	const ended = () => {
		pace.rest();
		if (wanted || !deep || leaving !== null) return;
		leaving = performance.now();
		map.triggerRepaint();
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
			build();
			watchPainter();
		},
		onRemove() {
			stop();
			unwatch();
			dropPictures();
			deep?.destroy();
			deep = null;
			gl?.deleteProgram(program);
			gl?.deleteProgram(easing);
			gl?.deleteBuffer(quad);
			at.clear();
			gl = program = easing = quad = null;
		},
		prerender(_gl: WebGLRenderingContext, args: maplibregl.CustomRenderMethodInput) {
			follow(args.defaultProjectionData.mainMatrix);
			march(args.defaultProjectionData.mainMatrix);
		},
		render(_gl: WebGLRenderingContext, args: maplibregl.CustomRenderMethodInput) {
			if (!gl || !program) return;
			const now = performance.now();
			const world = WORLD * 2 ** map.getZoom();
			const dt = still.matches ? 0 : Math.min(0.25, (now - last) / 1000);
			last = now;
			const above = rayed ? deep : null;
			/** The change to the flat fog: 0..1 as that comes up underneath, 1..2 as the other fades. */
			const gone = above && leaving !== null ? Math.min(2, (now - leaving) / DOWN_MS) : 0;
			const under = Math.min(1, gone);
			const flat = !above || under > 0;
			if (flat)
				for (const k of [0, 1]) for (const i of [0, 1]) drifted[k][i] += (DRIFT[k][i] * dt) / world;

			const { middle } = view();
			const local = localMatrix(Array.from(args.defaultProjectionData.mainMatrix), middle, world);
			const o = opening(now);
			const { eased, shown, seen } = o;
			const down = fallen(now);

			gl.useProgram(program);
			gl.uniformMatrix4fv(u('u_matrix'), false, local);
			gl.uniform1f(u('u_reach'), reach());
			tell(u, o, { down: down * 1.34 * (above ? under : 1), drift: drifted, fine: 1.7 });
			gl.uniform1f(u('u_cell'), look.swell);
			ground();
			gl.enable(gl.BLEND);
			if (initial.ground.onDark && look.lift > 0 && seen > 0) {
				// Ground times (1 + lift): brighter in its own colours.
				gl.uniform1f(u('u_pass'), above ? -1 : 0);
				gl.uniform1f(u('u_lift'), look.lift * down);
				gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE, gl.ZERO, gl.ONE);
				gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			}
			if (flat) {
				gl.uniform1f(u('u_pass'), 1);
				gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
				gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			}
			above?.lay(1 - Math.max(0, gone - 1));
			// Faded out: it is freed, and the next picture is without it.
			const changing = above !== null && leaving !== null;
			if (gone === 2) dropDeep();

			// A fade runs at full speed, also with reduced motion: that asks for no drift. The easing too,
			// while the opening can still move.
			const settling = eased !== null && now - changed < SETTLE_MS;
			if (changing || now - fall.at < fall.ms || (shown && seen < 1) || settling)
				map.triggerRepaint();
			else if (!timer && !above && down > 0 && !still.matches && !document.hidden)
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
	map.on('sourcedata', data);
	map.on('moveend', ended);
	map.on('webglcontextlost', lost);
	map.on('webglcontextrestored', restored);
	map.addLayer(layer, initial.ground.before);

	return {
		id,
		open(h) {
			if (h === heat) return;
			if (!heat || !h) openedAt = 0;
			// Nothing to ease from once it has been closed.
			if (!h) was = null;
			heat = h;
			changed = performance.now();
			map.triggerRepaint();
		},
		look(l) {
			look = l;
			map.triggerRepaint();
		},
		destroy() {
			document.removeEventListener('visibilitychange', wake);
			still.removeEventListener('change', wake);
			map.off('sourcedata', data);
			map.off('moveend', ended);
			map.off('webglcontextlost', lost);
			map.off('webglcontextrestored', restored);
			if (map.getLayer(id)) map.removeLayer(id);
		}
	};
}
