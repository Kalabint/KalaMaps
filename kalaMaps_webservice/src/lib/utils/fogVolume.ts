/**
 * The fog with depth: a low layer over the ground whose swells rays are marched through, at half the
 * canvas' size, lit from the north-west. It does not drift: nothing is drawn while nothing moves.
 * fogCover.ts draws it where the device keeps up (fogPace.ts), and its own flat fog where not.
 */

/** The second noise is so much finer than the first. */
export const FINE = 2.6;
/** Height of the layer, CSS px at the middle of the view. */
const LAYER = 64;

type Uniform = WebGLUniformLocation | null;

const SCREEN_VERTEX = `
attribute vec2 a_at;
varying vec2 v_ndc;
void main() {
	v_ndc = a_at;
	gl_Position = vec4(a_at, 0.0, 1.0);
}`;

/** Gradient noise on the same cells as fogCover's swells, and what the rays ask of the opening. */
const fragment = (octaves: number, level: string) => `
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
uniform float u_fine;
uniform vec4 u_first[${octaves}];
uniform vec4 u_second[${octaves}];
uniform vec3 u_turn[${octaves}];
// theme-lint: data colour (the fog's greys, the same on every map)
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
	/** Clip from the ground, CSS px from the view's middle. */
	matrix: Float32Array;
	pitch: number;
}

export type Deep = ReturnType<typeof createDeep>;

/** Throws where the card does not take the shaders. The quad's buffer is the caller's. */
export function createDeep(gl: WebGLRenderingContext, octaves: number, level: string) {
	const compile = (type: number, source: string) => {
		const s = gl.createShader(type)!;
		gl.shaderSource(s, source);
		gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
			throw new Error(`fog: ${gl.getShaderInfoLog(s)}`);
		return s;
	};
	const link = (source: string) => {
		const p = gl.createProgram()!;
		gl.attachShader(p, compile(gl.VERTEX_SHADER, SCREEN_VERTEX));
		gl.attachShader(p, compile(gl.FRAGMENT_SHADER, source));
		gl.bindAttribLocation(p, 0, 'a_at');
		gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS))
			throw new Error(`fog: ${gl.getProgramInfoLog(p)}`);
		const at = new Map<string, Uniform>();
		const u = (name: string): Uniform => {
			if (!at.has(name)) at.set(name, gl.getUniformLocation(p, name));
			return at.get(name)!;
		};
		return { p, u };
	};
	const march = link(fragment(octaves, level));
	const lay = link(LAY);
	let half: { texture: WebGLTexture; buffer: WebGLFramebuffer; w: number; h: number } | null = null;

	const dropHalf = () => {
		if (half) {
			gl.deleteTexture(half.texture);
			gl.deleteFramebuffer(half.buffer);
		}
		half = null;
	};
	/** The rays' picture, half the canvas; false where the card refuses it. */
	const target = (w: number, h: number): boolean => {
		if (half?.w === w && half.h === h) return true;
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
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return true;
		dropHalf();
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return false;
	};
	const quad = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

	return {
		/** The rays, offscreen, before the map's own picture. False: this card cannot. */
		prepare(frame: Frame, width: number, height: number): boolean {
			const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
			if (!target(w, h)) return false;
			const back = inverse(frame.matrix);
			if (!back) return true;
			gl.bindFramebuffer(gl.FRAMEBUFFER, half!.buffer);
			gl.viewport(0, 0, w, h);
			gl.useProgram(march.p);
			frame.set(march.u);
			gl.uniformMatrix4fv(march.u('u_matrix'), false, frame.matrix);
			gl.uniformMatrix4fv(march.u('u_inverse'), false, back);
			gl.uniform1f(march.u('u_fine'), FINE);
			gl.uniform1f(march.u('u_height'), LAYER);
			// A flat view looks straight down the layer: few steps do.
			gl.uniform1f(march.u('u_steps'), Math.round(4 + 8 * Math.min(1, frame.pitch / 45)));
			gl.disable(gl.BLEND);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			quad();
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, width, height);
			return true;
		},
		/** The rays' picture over the map's. */
		lay() {
			if (!half) return;
			gl.useProgram(lay.p);
			gl.activeTexture(gl.TEXTURE1);
			gl.bindTexture(gl.TEXTURE_2D, half.texture);
			gl.activeTexture(gl.TEXTURE0);
			gl.uniform1i(lay.u('u_fog'), 1);
			gl.enable(gl.BLEND);
			gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			quad();
		},
		destroy() {
			dropHalf();
			gl.deleteProgram(march.p);
			gl.deleteProgram(lay.p);
		}
	};
}
