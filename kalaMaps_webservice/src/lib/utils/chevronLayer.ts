/**
 * The chevrons of one drawn drive and the marks at its two ends, as one deck
 * layer over the track line. Never picked: a tap goes to the line under it. It
 * computes again only when its track changes or the zoom reaches another whole
 * step, so a pan costs a comparison.
 */
import { CompositeLayer, type UpdateParameters } from '@deck.gl/core';
import { IconLayer } from '@deck.gl/layers';
import type { TrackSegment } from '$lib/utils/follow/pathClick';
import type { TrackPoint } from '$lib/utils/follow/trackLod';
import { trackChevrons, type Chevron } from '$lib/utils/trackChevrons';

// theme-lint: data colour (track direction and end marks, the same on every map)
const svg = (body: string) =>
	`data:image/svg+xml;charset=utf-8,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32">${body}</svg>`
	)}`;
const stroke = (colour: string, width: number) =>
	`<path d="M11 7 L21 16 L11 25" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

const icon = (url: string, id: string) => ({ url, id, width: 64, height: 64 });
/** White in a dark rim: the rim carries it on yellow and a bright map, the white on dark blue. */
const CHEVRON = icon(svg(stroke('#111', 10) + stroke('#fff', 4.5)), 'track-chevron');
/** Round and green where the drive starts, square and red where it ends. */
const START = icon(
	svg('<circle cx="16" cy="16" r="10" fill="#16a34a" stroke="#fff" stroke-width="4"/>'),
	'track-start'
);
const END = icon(
	svg(
		'<rect x="7" y="7" width="18" height="18" rx="2" fill="#dc2626" stroke="#fff" stroke-width="4"/>'
	),
	'track-end'
);

const CHEVRON_PX = 14;
const END_PX = 18;
/** The share of its strength a chevron ahead of the playhead keeps. */
const AHEAD_ALPHA = 90;

export interface ChevronLayerProps {
	data: TrackSegment[];
	/** The fixes the segments came from and the line that stays while they are refined. */
	positions?: readonly TrackPoint[];
	base?: readonly TrackPoint[];
	/** Playback: the fix the playhead has reached; what lies ahead is fainter. Null: all alike. */
	behind?: number | null;
	/** Marks at the start and the end; off for a line still being driven, 'start' for
	 *  one that has its start and no end yet. */
	ends?: boolean | 'start';
}

// A type, not an interface: deck's layer state is an indexed record.
type State = {
	zoom: number;
	chevrons: Chevron[];
	ends: { position: number[]; end: boolean }[];
};

export class TrackChevronLayer extends CompositeLayer<ChevronLayerProps> {
	static layerName = 'TrackChevronLayer';
	static defaultProps = { behind: null, ends: true };
	declare state: State;

	shouldUpdateState({ changeFlags }: UpdateParameters<this>): boolean {
		return (
			changeFlags.propsOrDataChanged !== false ||
			(Boolean(changeFlags.viewportChanged) &&
				Math.round(this.context.viewport.zoom) !== this.state.zoom)
		);
	}

	updateState({ props, oldProps }: UpdateParameters<this>): void {
		const zoom = Math.round(this.context.viewport.zoom);
		const same =
			zoom === this.state.zoom &&
			props.data === oldProps.data &&
			props.positions === oldProps.positions &&
			props.base === oldProps.base;
		if (same) return;
		const { data, positions, base } = props;
		const anchor = positions && base ? { positions, base } : undefined;
		const ends = [];
		if (data.length) {
			// The base's ends are the drive's own, also where a long chord is not drawn.
			const line = base && base.length > 1 ? base : null;
			const first = line ? [line[0].lng, line[0].lat] : data[0].path[0];
			const last = line
				? [line[line.length - 1].lng, line[line.length - 1].lat]
				: data[data.length - 1].path[1];
			ends.push({ position: first, end: false }, { position: last, end: true });
		}
		this.setState({ zoom, chevrons: trackChevrons(data, zoom, anchor), ends });
	}

	renderLayers() {
		const { chevrons, ends } = this.state;
		const { behind } = this.props;
		// The chevrons are in driving order: their count behind the playhead is all that recolours.
		let passed = chevrons.length;
		if (behind !== null && behind !== undefined) {
			passed = 0;
			let hi = chevrons.length;
			while (passed < hi) {
				const mid = (passed + hi) >> 1;
				if (chevrons[mid].idx < behind) passed = mid + 1;
				else hi = mid;
			}
		}
		return [
			new IconLayer<Chevron>(
				this.getSubLayerProps({ id: 'chevrons', updateTriggers: { getColor: [passed] } }),
				{
					data: chevrons,
					// Flat on the map, so that it turns and tilts with the line.
					billboard: false,
					getPosition: (d) => d.position,
					getIcon: () => CHEVRON,
					getAngle: (d) => d.angle,
					getSize: CHEVRON_PX,
					getColor: (_d, { index }) => [0, 0, 0, index < passed ? 235 : AHEAD_ALPHA]
				}
			),
			...(this.props.ends
				? [
						new IconLayer<State['ends'][number]>(this.getSubLayerProps({ id: 'ends' }), {
							data: this.props.ends === 'start' ? ends.slice(0, 1) : ends,
							getPosition: (d) => d.position as [number, number],
							getIcon: (d) => (d.end ? END : START),
							getSize: END_PX
						})
					]
				: [])
		];
	}
}

/** The DeckGLOverlay config for a drawn drive's chevrons. */
export function chevronConfig(id: string, props: ChevronLayerProps) {
	return { id, type: 'TrackChevrons', pickable: false, ...props };
}
