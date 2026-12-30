/**
 * The alarms of the drive on the map: one mark each at its place, and a popup
 * that says what it was, on hover until the pointer leaves, on a tap until it is
 * closed. The popup's link opens the same moment in the Drives chart.
 */
import * as maplibregl from 'maplibre-gl';
import type { DriveAlarm } from '$lib/shared/driveAlarms';
import { alarmText } from './alarmText';
import { clockSecAt } from './dateLabels';
import { tripHref } from './urlState';

type Trip = Parameters<typeof tripHref>[1];
type Placed = DriveAlarm & { lat: number; lon: number };

/** --km-series-purple of the dark theme: no speed of the Turbo scale looks like it. */
const FILL = [168, 85, 247, 255]; // theme-lint: data colour (alarm mark)
/** The track's vertices sit at z=1. */
const MARK_Z = 2;
/** Marks this near the one tapped, screen px, are told with it: a finger cannot part them. */
const TOGETHER_PX = 16;

export const placed = (alarms: DriveAlarm[]): Placed[] =>
	alarms.filter((a): a is Placed => a.lat !== null && a.lon !== null);

/** `hit` and every mark lying on or beside it on screen, earliest first. */
export function alarmsAt(map: Pick<maplibregl.Map, 'project'>, all: Placed[], hit: Placed) {
	const p = map.project([hit.lon, hit.lat]);
	return all.filter((a) => {
		const q = map.project([a.lon, a.lat]);
		return Math.hypot(q.x - p.x, q.y - p.y) <= TOGETHER_PX;
	});
}

function body(alarms: Placed[], trip: Trip, hit: Placed): HTMLElement {
	const box = document.createElement('div');
	// Many marks can lie on one spot: the list scrolls, the link stays.
	const list = box.appendChild(document.createElement('div'));
	list.className = 'list';
	for (const a of alarms) {
		const line = list.appendChild(document.createElement('p'));
		// The name is the device's own text: never as markup.
		line.appendChild(document.createElement('strong')).textContent = alarmText(a);
		line.appendChild(document.createElement('span')).textContent = clockSecAt(a.t);
	}
	const link = box.appendChild(document.createElement('a'));
	link.href = `${tripHref('/insights/drives', trip)}&at=${Math.round(hit.t)}`;
	link.textContent = 'Show in Drives';
	return box;
}

export function createAlarmPopup() {
	let popup: maplibregl.Popup | null = null;
	let pinned = false;

	function close(): void {
		popup?.remove();
		popup = null;
		pinned = false;
	}

	/** `hit`: the mark pointed at, where the popup stands and what its link names. */
	function open(
		map: maplibregl.Map,
		alarms: Placed[],
		trip: Trip,
		pin: boolean,
		hit: Placed = alarms[0]
	): void {
		if (pinned && !pin) return;
		close();
		const next = new maplibregl.Popup({
			className: 'km-alarm-pop',
			closeOnClick: false,
			closeButton: pin,
			focusAfterOpen: false,
			offset: 12
		})
			.setLngLat([hit.lon, hit.lat])
			.setDOMContent(body(alarms, trip, hit))
			.addTo(map);
		next.on('close', () => {
			if (popup === next) {
				popup = null;
				pinned = false;
			}
		});
		popup = next;
		pinned = pin;
	}

	/** The pointer left the marks: a popup only hovered open goes. */
	function leave(): void {
		if (!pinned) close();
	}

	return { open, leave, close };
}

/** The DeckGLOverlay config of the marks; `on.tap` and `on.hover` get the mark hit, or none. */
export function alarmLayer(
	alarms: Placed[],
	on: { tap: (a: Placed) => void; hover: (a: Placed | null) => void }
): Record<string, unknown> {
	return {
		id: 'drive-alarms',
		type: 'ScatterplotLayer',
		data: alarms,
		getPosition: (a: Placed) => [a.lon, a.lat, MARK_Z],
		getFillColor: FILL,
		getLineColor: [255, 255, 255, 255], // theme-lint: data colour (alarm mark ring)
		stroked: true,
		lineWidthMinPixels: 2,
		radiusMinPixels: 7,
		radiusMaxPixels: 7,
		autoHighlight: false,
		props: {
			onClick: (info: { object?: Placed }) => {
				if (!info.object) return false;
				on.tap(info.object);
				// The mark's tap is its own: no mode of the map takes it.
				return true;
			},
			onHover: (info: { object?: Placed }) => on.hover(info.object ?? null)
		}
	};
}
