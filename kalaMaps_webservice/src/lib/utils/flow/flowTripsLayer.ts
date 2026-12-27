/**
 * TripsLayer whose particles repeat: timestamps are in periods and the shader takes the
 * age modulo 1, so one line carries a particle every period without its path being
 * repeated, and the loop has no seam. The time is read at draw, so a frame is a repaint
 * of the map and no layer update.
 */
import { TripsLayer } from '@deck.gl/geo-layers';
import { PathLayer } from '@deck.gl/layers';

/** How long a particle's tail is, s: its length is this times its speed. */
const TAIL_S = 0.85;
/** Standing still, the tails are longer, so that each stroke shows which way it goes. */
const PAUSED_TAIL_S = 1.5;

export interface FlowClock {
	seconds(): number;
	paused(): boolean;
}

export class FlowTripsLayer extends TripsLayer {
	static layerName = 'FlowTripsLayer';

	getShaders() {
		const shaders = super.getShaders();
		shaders.inject = {
			...shaders.inject,
			'fs:DECKGL_FILTER_COLOR': `\
float age = fract(trips.currentTime - vTime);
if (age > trips.trailLength) {
  discard;
}
float head = 1.0 - age / trips.trailLength;
// A comet: a round nose, thinning and fading towards the tail.
float nose = clamp((head - 0.82) / 0.18, 0.0, 1.0);
float width = mix(0.2, 1.0, head) * sqrt(max(0.0, 1.0 - nose * nose));
float across = abs(geometry.uv.x);
color.rgb = mix(color.rgb, vec3(1.0), head * head * head * 0.5);
color.a *= pow(head, 0.7) * (1.0 - smoothstep(width * 0.45, width + 0.001, across));
`
		};
		return shaders;
	}

	draw(params: Parameters<PathLayer['draw']>[0]) {
		const { clock, periodS } = this.props as unknown as { clock: FlowClock; periodS: number };
		const tail = clock.paused() ? PAUSED_TAIL_S : TAIL_S;
		const model = (
			this.state as unknown as { model: { shaderInputs: { setProps(p: unknown): void } } }
		).model;
		model.shaderInputs.setProps({
			trips: {
				fadeTrail: true,
				trailLength: Math.min(0.85, tail / periodS),
				currentTime: (clock.seconds() / periodS) % 1
			}
		});
		// TripsLayer's own draw would set the uniforms from its props.
		PathLayer.prototype.draw.call(this, params);
	}
}
