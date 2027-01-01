/**
 * Mock-up: three fogs with volume to choose from, behind the address's `fogvol=a|b|c`. Without it fogCover.ts draws as ever. To be removed with the choice.
 *
 *   a  thickness: one sheet with an inner relief, lit from the north-west, a shadow at its edge
 *   b  sheets at four heights, which shift against each other and against the ground
 *   c  a low layer marched through by rays, at half resolution
 *
 * None of them drifts: nothing is drawn while nothing moves.
 */

export type Variant = 'a' | 'b' | 'c';

/**
 * The variant the address names; null: today's fog. Read when a map mounts its fog, not as the
 * module loads: after a sign-in it loads while the address is still that of the sign-in.
 */
export function variant(): Variant | null {
	if (typeof location === 'undefined') return null;
	return (/[?&]fogvol=([abc])\b/.exec(location.search)?.[1] as Variant | undefined) ?? null;
}

/** The second noise is so much finer than the first. */
export const FINE: Record<Variant, number> = { a: 3.4, b: 2.1, c: 2.6 };

/** Heights of b's sheets and of c's layer, CSS px at the middle of the view. */
const SHEETS = [3, 20, 46, 78];
const LAYER = 64;

type Uniform = WebGLUniformLocation | null;

/** Gradient noise on the same cells as fogCover's swells, and what every variant asks of the opening. */
const common = (octaves: number, level: string) => `
precision highp float;
uniform sampler2D u_density;
uniform mat4 u_matrix;
uniform vec2 u_size;
uniform float u_ratio;
uniform float u_seen;
uniform float u_down;
uniform float u_thick;
uniform float u_eased;
uniform float u_edge;
uniform float u_cell;
uniform float u_lift;
uniform float u_fine;
uniform vec4 u_first[${octaves}];
uniform vec4 u_second[${octaves}];
uniform vec3 u_turn[${octaves}];
// theme-lint: data colour (the fog's greys, the same on every map)
const vec3 LOW = vec3(0.29, 0.335, 0.40);
const vec3 HIGH = vec3(0.42, 0.47, 0.54);
const vec3 SHADE = vec3(0.17, 0.21, 0.28);
const vec3 SUNLIT = vec3(0.66, 0.70, 0.76);
/** Towards the light, on the ground: x east, y south. */
const vec2 SUN = vec2(-0.6, -0.8);
${level}

float hash(vec2 p) {
	vec3 q = fract(vec3(p.xyx) * 0.1031);
	q += dot(q, q.yzx + 33.33);
	return fract((q.x + q.y) * q.z);
}
float slope(vec2 i, vec2 f) {
	float a = 6.2832 * hash(mod(i, 256.0));
	return dot(vec2(cos(a), sin(a)), f);
}
float swell(vec2 whole, vec2 rest) {
	vec2 i = floor(rest);
	vec2 f = rest - i;
	i += whole;
	vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	return 0.5 + 0.85 * mix(
		mix(slope(i, f), slope(i + vec2(1, 0), f - vec2(1, 0)), u.x),
		mix(slope(i + vec2(0, 1), f - vec2(0, 1)), slope(i + vec2(1, 1), f - vec2(1, 1)), u.x), u.y);
}
vec2 turned(vec3 t, vec2 at) {
	return vec2(t.x * at.x - t.y * at.y, t.y * at.x + t.x * at.y);
}
/** The large swells at a ground point, CSS px; about 0.2..0.8. */
float large(vec2 at) {
	float sum = 0.0;
	for (int i = 0; i < ${octaves}; i++) sum += u_turn[i].z * swell(u_first[i].xy, u_first[i].zw + turned(u_turn[i], at));
	return sum;
}
/** The small ones. */
float small(vec2 at) {
	float sum = 0.0;
	for (int i = 0; i < ${octaves}; i++) sum += u_turn[i].z * swell(u_second[i].xy, u_second[i].zw + turned(u_turn[i], u_fine * at));
	return sum;
}
/** Where on the screen a ground point is, 0..1. */
vec2 onScreen(vec2 at) {
	vec4 q = u_matrix * vec4(at, 0.0, 1.0);
	return q.xy / q.w * 0.5 + 0.5;
}
/** How far the drives have opened the fog there, 0..1. */
float opened(vec2 uv) {
	float t = texture2D(u_density, uv).r;
	if (u_eased < 0.5) t = level(t);
	return t;
}
float cleared(float t) {
	return u_seen * smoothstep(0.0, 1.0, t);
}
`;

const FLAT_VERTEX = `
attribute vec2 a_at;
uniform mat4 u_matrix;
uniform float u_reach;
uniform float u_height;
varying vec2 v_at;
void main() {
	v_at = a_at * u_reach;
	gl_Position = u_matrix * vec4(v_at, u_height, 1.0);
}`;

/** Today's lift of the opened ground on the dark map, shared by the three. */
const LIFT = `
	if (u_pass < 0.5) {
		gl_FragColor = vec4(vec3(u_lift * cleared(opened(gl_FragCoord.xy / u_size))), 1.0);
		return;
	}`;

const A = `
uniform float u_pass;
varying vec2 v_at;
float relief(vec2 at, out float torn) {
	float big = large(at);
	float fine = small(at);
	torn = fine;
	return clamp((0.68 * big + 0.32 * fine - 0.5) * 2.2 + 0.5, 0.0, 1.0);
}
/** The opening with a wider edge: a mean of its surroundings outside, the drives' own picture inside. */
float wide(vec2 uv, float reach) {
	float t = opened(uv);
	vec2 d = vec2(reach * u_ratio) / u_size;
	float round = 0.25 * (opened(uv + vec2(d.x, d.y * 0.4)) + opened(uv - vec2(d.x, d.y * 0.4)) +
		opened(uv + vec2(-d.x * 0.4, d.y)) + opened(uv - vec2(-d.x * 0.4, d.y)));
	return cleared(mix(0.45 * t + 0.55 * round, t, smoothstep(0.45, 0.95, t)));
}
void main() {
	${LIFT}
	float fine;
	float h = relief(v_at, fine);
	float big = large(v_at + 0.37 * u_cell);
	vec2 torn = u_edge * u_ratio * vec2(big - 0.5 + 1.4 * (fine - 0.5), h - 0.5) / u_size;
	float uneven = (0.25 + 1.3 * big) * u_edge;
	float open = wide(gl_FragCoord.xy / u_size + torn, uneven);
	float body = 1.0 - open;
	// Light on the relief: how much higher this is than towards the sun.
	float far;
	float hs = relief(v_at + 20.0 * SUN, far);
	float openSun = cleared(opened(onScreen(v_at + 20.0 * SUN) + torn));
	float lit = clamp((h * body - hs * (1.0 - openSun)) * 2.4, -1.0, 1.0);
	vec3 color = mix(LOW, HIGH, smoothstep(0.1, 0.9, h));
	color = mix(color, lit > 0.0 ? SUNLIT : SHADE, abs(lit) * 0.85);
	float a = u_thick * u_down * body * mix(1.0, 0.86 + 0.14 * h, open);
	// The shadow the fog towards the sun throws on the opened ground.
	float shade = open * (1.0 - cleared(opened(onScreen(v_at + 15.0 * SUN) + torn))) * 0.5 * u_down;
	// A blue shadow: a black one turns the bright map's ground olive.
	gl_FragColor = vec4(color * a + SHADE * 0.6 * shade * (1.0 - a), a + shade * (1.0 - a));
}`;

const B = `
uniform float u_pass;
uniform float u_sheet;
uniform float u_height;
varying vec2 v_at;
float billow(vec2 at, int i) {
	if (i == 0) return large(at);
	if (i == 1) return small(at + 1.3 * u_cell);
	if (i == 2) return large(at + 2.7 * u_cell);
	return small(at + 4.1 * u_cell);
}
void main() {
	${LIFT}
	int i = int(u_sheet);
	float n = billow(v_at, i);
	float toSun = billow(v_at + 16.0 * SUN, i);
	vec2 torn = u_edge * u_ratio * vec2(n - 0.5, toSun - 0.5) / u_size;
	// Open where the ground under this piece of the sheet was driven, and where the ground seen
	// through it was: the roads stay clear at any tilt.
	float under = cleared(opened(onScreen(v_at) + torn));
	float behind = cleared(opened(gl_FragCoord.xy / u_size + torn));
	float puff = smoothstep(0.34, 0.66, n);
	float much = i == 0 ? 0.8 : i == 1 ? 0.62 * puff + 0.08 : i == 2 ? 0.66 * puff * puff : 0.5 * puff * puff;
	float a = u_thick * u_down * much * (1.0 - behind) * (1.0 - (i == 0 ? 1.0 : 0.85) * under);
	float up = u_sheet / 3.0;
	vec3 color = mix(mix(SHADE, LOW, 0.55), HIGH * 1.12, up);
	float lit = clamp((n - toSun) * 5.0, -1.0, 1.0);
	color = mix(color, lit > 0.0 ? SUNLIT : SHADE, abs(lit) * (0.35 + 0.4 * up));
	gl_FragColor = vec4(color * a, a);
}`;

const SCREEN_VERTEX = `
attribute vec2 a_at;
varying vec2 v_ndc;
void main() {
	v_ndc = a_at;
	gl_Position = vec4(a_at, 0.0, 1.0);
}`;

const C = `
uniform mat4 u_inverse;
uniform float u_height;
uniform float u_steps;
varying vec2 v_ndc;
/** The fog's top over a ground point, as a part of the layer. */
float top(vec2 at) {
	return 0.3 + 0.7 * smoothstep(0.32, 0.68, 0.65 * large(at) + 0.35 * small(at));
}
void main() {
	vec4 n4 = u_inverse * vec4(v_ndc, -1.0, 1.0);
	vec4 f4 = u_inverse * vec4(v_ndc, 1.0, 1.0);
	vec3 near = n4.xyz / n4.w;
	vec3 ray = f4.xyz / f4.w - near;
	if (ray.z >= 0.0) discard;
	float enter = max((u_height - near.z) / ray.z, 0.0);
	float leave = -near.z / ray.z;
	if (leave <= enter) discard;
	// Behind roads seen through the fog there is none: the ground the ray ends on decides too.
	float behind = cleared(opened(v_ndc * 0.5 + 0.5));
	if (behind > 0.995) discard;
	float path = (leave - enter) * length(ray) / u_steps;
	// A closed column is as thick as today's fog.
	float thin = 4.6 / u_height;
	vec4 sum = vec4(0.0);
	for (int i = 0; i < 12; i++) {
		if (float(i) >= u_steps || sum.a > 0.98) break;
		vec3 p = near + ray * mix(enter, leave, (float(i) + 0.5) / u_steps);
		// The swells lean with the height, or the layer would be columns.
		vec2 at = p.xy + p.z * vec2(1.1, 0.8);
		float t = top(at);
		float z = p.z / u_height;
		float d = smoothstep(t, t * 0.45, z);
		if (d <= 0.0) continue;
		vec2 torn = u_edge * u_ratio * vec2(t - 0.65, z - 0.3) / u_size;
		d *= (1.0 - cleared(opened(onScreen(p.xy) + torn))) * (1.0 - behind);
		if (d <= 0.0) continue;
		// Lit where the fog is lower towards the sun, darker deep inside.
		float lit = clamp((t - top(at + 18.0 * SUN)) * 2.5, -1.0, 1.0);
		vec3 color = mix(SHADE, HIGH * 1.1, smoothstep(0.0, 0.75, z));
		color = mix(color, lit > 0.0 ? SUNLIT : SHADE, abs(lit) * 0.6);
		float a = 1.0 - exp(-thin * d * path);
		sum += vec4(color * a, a) * (1.0 - sum.a);
	}
	gl_FragColor = sum * u_thick * u_down;
}`;

const LAY = `
precision highp float;
uniform sampler2D u_fog;
uniform sampler2D u_density;
uniform vec2 u_size;
varying vec2 v_ndc;
void main() {
	gl_FragColor = texture2D(u_fog, v_ndc * 0.5 + 0.5);
}`;

/** The inverse of a 4 x 4 matrix, column major; null where it has none. */
export function inverse(m: ArrayLike<number>): Float32Array | null {
	const a = Array.from({ length: 4 }, (_, r) => [
		...[0, 1, 2, 3].map((c) => m[4 * c + r]),
		...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0))
	]);
	for (let c = 0; c < 4; c++) {
		let p = c;
		for (let r = c + 1; r < 4; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
		if (!a[p][c]) return null;
		[a[c], a[p]] = [a[p], a[c]];
		const k = 1 / a[c][c];
		a[c] = a[c].map((v) => v * k);
		for (let r = 0; r < 4; r++)
			if (r !== c) {
				const f = a[r][c];
				a[r] = a[r].map((v, i) => v - f * a[c][i]);
			}
	}
	return new Float32Array([0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => a[r][4 + c])));
}

export interface Frame {
	/** Sets what fogCover.ts knows of this picture: the noise, the opening, the look. */
	set(u: (name: string) => Uniform): void;
	matrix: Float32Array;
	pitch: number;
	/** How much brighter the opened ground gets; 0: not at all. */
	lift: number;
}

export function createVolume(
	gl: WebGLRenderingContext,
	variant: Variant,
	octaves: number,
	level: string
) {
	const compile = (type: number, source: string) => {
		const s = gl.createShader(type)!;
		gl.shaderSource(s, source);
		gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
			throw new Error(`fog ${variant}: ${gl.getShaderInfoLog(s)}`);
		return s;
	};
	const link = (vertex: string, fragment: string) => {
		const p = gl.createProgram()!;
		gl.attachShader(p, compile(gl.VERTEX_SHADER, vertex));
		gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment));
		gl.bindAttribLocation(p, 0, 'a_at');
		gl.linkProgram(p);
		const at = new Map<string, Uniform>();
		const u = (name: string): Uniform => {
			if (!at.has(name)) at.set(name, gl.getUniformLocation(p, name));
			return at.get(name)!;
		};
		return { p, u };
	};
	const body = { a: A, b: B, c: C }[variant];
	const main = link(variant === 'c' ? SCREEN_VERTEX : FLAT_VERTEX, common(octaves, level) + body);
	// c: the lift of the ground is a flat sheet as a's, the rays go into a picture of half the size.
	const ground = variant === 'c' ? link(FLAT_VERTEX, common(octaves, level) + A) : null;
	const lay = variant === 'c' ? link(SCREEN_VERTEX, LAY) : null;
	let half: { texture: WebGLTexture; buffer: WebGLFramebuffer; w: number; h: number } | null = null;

	const dropHalf = () => {
		if (half) {
			gl.deleteTexture(half.texture);
			gl.deleteFramebuffer(half.buffer);
		}
		half = null;
	};
	const use = (program: ReturnType<typeof link>, frame: Frame) => {
		gl.useProgram(program.p);
		frame.set(program.u);
		gl.uniformMatrix4fv(program.u('u_matrix'), false, frame.matrix);
		gl.uniform1f(program.u('u_fine'), FINE[variant]);
		return program.u;
	};
	const quad = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	const over = () =>
		gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	const lifted = (u: (name: string) => Uniform, lift: number) => {
		if (lift <= 0) return;
		gl.uniform1f(u('u_pass'), 0);
		gl.uniform1f(u('u_lift'), lift);
		gl.uniform1f(u('u_height'), 0);
		gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE, gl.ZERO, gl.ONE);
		quad();
	};
	/** b's sheets from `from` on, `count` of them; what stands higher than a sheet covers it. The
	 *  ground's lift goes with the highest, which lies over the names, as today's fog does. */
	const sheets = (frame: Frame, from: number, count: number) => {
		const u = use(main, frame);
		if (from === 3) {
			gl.disable(gl.DEPTH_TEST);
			lifted(u, frame.lift);
		}
		gl.uniform1f(u('u_pass'), 1);
		gl.enable(gl.DEPTH_TEST);
		gl.depthFunc(gl.LEQUAL);
		gl.depthMask(false);
		over();
		for (let i = from; i < from + count; i++) {
			gl.uniform1f(u('u_sheet'), i);
			gl.uniform1f(u('u_height'), SHEETS[i]);
			quad();
		}
	};

	return {
		/** Offscreen, before the map's own picture: c's rays. */
		prepare(frame: Frame, width: number, height: number) {
			if (variant !== 'c') return;
			const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
			if (!half || half.w !== w || half.h !== h) {
				dropHalf();
				const texture = gl.createTexture()!;
				gl.activeTexture(gl.TEXTURE1);
				gl.bindTexture(gl.TEXTURE_2D, texture);
				for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
					gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
				for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
					gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				gl.activeTexture(gl.TEXTURE0);
				const buffer = gl.createFramebuffer()!;
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
				gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
				half = { texture, buffer, w, h };
			}
			const back = inverse(frame.matrix);
			if (!back) return;
			gl.bindFramebuffer(gl.FRAMEBUFFER, half.buffer);
			gl.viewport(0, 0, w, h);
			const u = use(main, frame);
			gl.uniformMatrix4fv(u('u_inverse'), false, back);
			gl.uniform1f(u('u_height'), LAYER);
			// A flat view looks straight down the layer: few steps do.
			gl.uniform1f(u('u_steps'), Math.round(4 + 8 * Math.min(1, frame.pitch / 45)));
			gl.disable(gl.BLEND);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			quad();
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, width, height);
		},
		/** The fog, in the map's picture; the buffer with the quad is bound. */
		draw(frame: Frame) {
			gl.enable(gl.BLEND);
			if (variant === 'b') return sheets(frame, 0, 3);
			const flat = ground ?? main;
			const u = use(flat, frame);
			lifted(u, frame.lift);
			if (variant === 'a') {
				gl.uniform1f(u('u_pass'), 1);
				gl.uniform1f(u('u_height'), 0);
				over();
				return quad();
			}
			if (!half || !lay) return;
			gl.useProgram(lay.p);
			gl.activeTexture(gl.TEXTURE1);
			gl.bindTexture(gl.TEXTURE_2D, half.texture);
			gl.activeTexture(gl.TEXTURE0);
			gl.uniform1i(lay.u('u_fog'), 1);
			over();
			quad();
		},
		/** b's highest sheet, over the names; the buffer with the quad is bound. */
		drawTop(frame: Frame) {
			gl.enable(gl.BLEND);
			sheets(frame, 3, 1);
		},
		destroy() {
			dropHalf();
			for (const it of [main, ground, lay]) if (it) gl.deleteProgram(it.p);
		}
	};
}
