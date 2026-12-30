/**
 * Draws the particles' steps: every step is a short line that shows as the particle passes
 * along it and then goes out, as the flow demos' canvas did (6 % a picture). The steps lie
 * on the ground and are only ever added, so panning and zooming keep the trails, and a
 * picture uploads no more than the steps made since the last one.
 */
import type * as maplibregl from 'maplibre-gl';
import { FADE, type SelfFading } from '$lib/utils/fade';

/** What is left of a stroke after a second is e to the minus this. */
const GOES_OUT = 3.7;
/** Then nothing of it can be seen. */
export const TRAIL_S = 1.5;
/** Steps held at once. */
const ROOM = 1 << 16;
/** One step: x0, y0, x1, y1, begins, takes, r, g, b (0..1). */
export const FLOATS = 9;
/** The attributes of one step: name, floats, the first of them. */
const PER_STEP = [
	['a_line', 4, 0],
	['a_when', 2, 4],
	['a_colour', 3, 6]
] as const;
const UNIFORMS = ['u_matrix', 'u_size', 'u_width', 'u_core', 'u_now', 'u_opacity'] as const;
/** Offsets are floats: in px of the world at zoom 14, so that a street keeps its centimetres. */
export const SCALE = 512 * 2 ** 14;

const VERTEX = `#version 300 es
in vec2 a_corner;
in vec4 a_line;
in vec2 a_when;
in vec3 a_colour;
uniform mat4 u_matrix;
uniform vec2 u_size;
uniform float u_width;
uniform float u_now;
out float v_across;
out float v_age;
out vec3 v_colour;
void main() {
	float passed = clamp((u_now - a_when.x) / a_when.y, 0.0, 1.0);
	if (u_now < a_when.x || u_now - a_when.x - a_when.y > ${TRAIL_S.toFixed(2)}) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec4 from = u_matrix * vec4(a_line.xy, 0.0, 1.0);
	vec4 to = u_matrix * vec4(mix(a_line.xy, a_line.zw, passed), 0.0, 1.0);
	if (from.w <= 0.0 || to.w <= 0.0) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec2 way = (to.xy / to.w - from.xy / from.w) * u_size;
	float len = length(way);
	vec2 side = len > 0.0 ? vec2(-way.y, way.x) / len : vec2(0.0);
	vec4 at = a_corner.x < 0.5 ? from : to;
	at.xy += side * a_corner.y * u_width / u_size * at.w;
	gl_Position = at;
	v_across = a_corner.y;
	v_age = u_now - (a_when.x + a_when.y * passed * a_corner.x);
	v_colour = a_colour;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in float v_across;
in float v_age;
in vec3 v_colour;
uniform float u_opacity;
uniform float u_core;
out vec4 colour;
void main() {
	float across = abs(v_across);
	float edge = 1.0 - smoothstep(0.75, 1.0, across);
	// A thin dark rim parts it from the road it runs on.
	vec3 c = mix(v_colour, vec3(0.03), smoothstep(u_core - 0.12, u_core + 0.12, across));
	float a = edge * u_opacity * 0.95 * exp(-${GOES_OUT.toFixed(1)} * max(v_age, 0.0));
	colour = vec4(c * a, a);
}`;

export interface Strokes {
	/** Steps of FLOATS each: from and to as mercator offsets of `origin` times SCALE. */
	addAll(batch: Float32Array): void;
	/** The seconds of the clock the steps' times are in. */
	at(seconds: number): void;
	clear(): void;
	/** Takes the layer off the map at once. */
	destroy(): void;
}

export type StrokesMap = Pick<
	maplibregl.Map,
	'addLayer' | 'getLayer' | 'removeLayer' | 'getCanvas' | 'triggerRepaint'
>;

/** The linked program, or null: a map that cannot draw the strokes is still a map. */
function link(gl: WebGL2RenderingContext): WebGLProgram | null {
	const program = gl.createProgram()!;
	const shaders = [
		[gl.VERTEX_SHADER, VERTEX],
		[gl.FRAGMENT_SHADER, FRAGMENT]
	] as const;
	const logs = shaders.map(([type, source]) => {
		const s = gl.createShader(type)!;
		gl.shaderSource(s, source);
		gl.compileShader(s);
		gl.attachShader(program, s);
		return () => gl.getShaderInfoLog(s);
	});
	gl.linkProgram(program);
	if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
	console.error('flow:', gl.getProgramInfoLog(program), ...logs.map((log) => log()));
	gl.deleteProgram(program);
	return null;
}

/** `onfail`: this map cannot draw them (no WebGL2, or the shader does not build); the layer stays empty. */
export function mountStrokes(
	map: StrokesMap,
	id: string,
	origin: [number, number],
	look: { width: number },
	onfail: () => void
): Strokes {
	const steps = new Float32Array(ROOM * FLOATS);
	let next = 0;
	let filled = 0;
	/** How many steps before `next` are not on the card yet. */
	let fresh = 0;
	let gl: WebGL2RenderingContext | null = null;
	let program: WebGLProgram | null = null;
	let vao: WebGLVertexArrayObject | null = null;
	let corners: WebGLBuffer | null = null;
	let lines: WebGLBuffer | null = null;
	const at = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
	let now = 0;
	let fade = { from: 0, to: 1, at: performance.now(), ms: FADE.ms };
	const fading = () => performance.now() - fade.at < fade.ms;
	const opacity = () =>
		fading()
			? fade.from + ((fade.to - fade.from) * (performance.now() - fade.at)) / fade.ms
			: fade.to;

	const layer: SelfFading = {
		id,
		type: 'custom',
		renderingMode: '2d',
		fadeTo(to, ms) {
			fade = { from: opacity(), to, at: performance.now(), ms };
			map.triggerRepaint();
		},
		onAdd(_map: maplibregl.Map, context: WebGLRenderingContext) {
			if (!('createVertexArray' in context)) return onfail();
			const card = context as unknown as WebGL2RenderingContext;
			program = link(card);
			if (!program) return onfail();
			gl = card;
			for (const name of UNIFORMS) at[name] = gl.getUniformLocation(program, name);
			vao = gl.createVertexArray();
			gl.bindVertexArray(vao);
			corners = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, corners);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
			const corner = gl.getAttribLocation(program, 'a_corner');
			gl.enableVertexAttribArray(corner);
			gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
			lines = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, lines);
			gl.bufferData(gl.ARRAY_BUFFER, steps.byteLength, gl.DYNAMIC_DRAW);
			for (const [name, size, first] of PER_STEP) {
				const place = gl.getAttribLocation(program, name);
				gl.enableVertexAttribArray(place);
				gl.vertexAttribPointer(place, size, gl.FLOAT, false, FLOATS * 4, first * 4);
				gl.vertexAttribDivisor(place, 1);
			}
			gl.bindVertexArray(null);
			// A new buffer: all of the ring goes up again.
			fresh = filled;
		},
		onRemove() {
			gl?.deleteProgram(program);
			gl?.deleteBuffer(corners);
			gl?.deleteBuffer(lines);
			gl?.deleteVertexArray(vao);
			gl = program = vao = corners = lines = null;
		},
		render(_gl: WebGLRenderingContext, args: maplibregl.CustomRenderMethodInput) {
			if (fading()) map.triggerRepaint();
			if (!gl || !program || !filled) return;
			gl.bindVertexArray(vao);
			gl.bindBuffer(gl.ARRAY_BUFFER, lines);
			// What is new lies before `next`, and may run over the end of the ring.
			const many = Math.min(fresh, ROOM);
			const from = (next - many + ROOM) % ROOM;
			const first = Math.min(many, ROOM - from);
			if (first)
				gl.bufferSubData(gl.ARRAY_BUFFER, from * FLOATS * 4, steps, from * FLOATS, first * FLOATS);
			if (many > first) gl.bufferSubData(gl.ARRAY_BUFFER, 0, steps, 0, (many - first) * FLOATS);
			fresh = 0;
			// From mercator 0..1 to clip space.
			const m = Array.from(args.defaultProjectionData.mainMatrix);
			const local = new Float32Array(16);
			for (let r = 0; r < 4; r++) {
				local[r] = m[r] / SCALE;
				local[4 + r] = m[4 + r] / SCALE;
				local[8 + r] = m[8 + r] / SCALE;
				local[12 + r] = m[r] * origin[0] + m[4 + r] * origin[1] + m[12 + r];
			}
			const canvas = map.getCanvas();
			gl.useProgram(program);
			gl.uniformMatrix4fv(at.u_matrix, false, local);
			gl.uniform2f(at.u_size, canvas.clientWidth, canvas.clientHeight);
			gl.uniform1f(at.u_width, look.width * 1.45);
			gl.uniform1f(at.u_core, 0.66);
			gl.uniform1f(at.u_now, now);
			gl.uniform1f(at.u_opacity, opacity());
			gl.disable(gl.DEPTH_TEST);
			gl.disable(gl.STENCIL_TEST);
			gl.disable(gl.CULL_FACE);
			gl.enable(gl.BLEND);
			gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, filled);
			gl.bindVertexArray(null);
		}
	};
	map.addLayer(layer);

	return {
		addAll(batch) {
			const many = Math.min(batch.length / FLOATS, ROOM);
			const first = Math.min(many, ROOM - next);
			steps.set(batch.subarray(0, first * FLOATS), next * FLOATS);
			steps.set(batch.subarray(first * FLOATS, many * FLOATS));
			next = (next + many) % ROOM;
			filled = Math.min(filled + many, ROOM);
			fresh += many;
		},
		at(seconds) {
			now = seconds;
		},
		clear() {
			next = filled = fresh = 0;
		},
		destroy() {
			if (map.getLayer(id)) map.removeLayer(id);
		}
	};
}
