/**
 * A long press or a right click on the map's ground. A finger that moves, lifts
 * or is joined by a second one is a gesture, and the map keeps it.
 */
import type * as maplibregl from 'maplibre-gl';

const HOLD_MS = 600;
const SLOP_PX = 9;

export function onLongPress(
	map: maplibregl.Map,
	handle: (at: { lat: number; lng: number }) => void
): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let from: { x: number; y: number } | null = null;
	let firedAt = 0;
	/** The finger down has had its answer. */
	let held = false;
	const cancel = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};
	const fire = (at: { lat: number; lng: number }) => {
		cancel();
		// Android sends contextmenu for the same press the timer has answered.
		if (Date.now() - firedAt < 1000) return;
		firedAt = Date.now();
		handle(at);
	};
	const onStart = (e: maplibregl.MapTouchEvent) => {
		cancel();
		held = false;
		if (e.originalEvent.touches.length !== 1) return;
		from = e.point;
		const at = e.lngLat;
		timer = setTimeout(() => {
			held = true;
			fire(at);
		}, HOLD_MS);
	};
	const onEnd = (e: maplibregl.MapTouchEvent) => {
		cancel();
		// Lifting the finger must not click what has opened under it.
		if (held) e.originalEvent.preventDefault();
		held = false;
	};
	const onMove = (e: maplibregl.MapTouchEvent) => {
		if (from && Math.hypot(e.point.x - from.x, e.point.y - from.y) > SLOP_PX) cancel();
	};
	const onMenu = (e: maplibregl.MapMouseEvent) => fire(e.lngLat);
	map.on('touchstart', onStart);
	map.on('touchmove', onMove);
	map.on('touchend', onEnd);
	map.on('touchcancel', cancel);
	map.on('movestart', cancel);
	map.on('contextmenu', onMenu);
	return () => {
		cancel();
		map.off('touchstart', onStart);
		map.off('touchmove', onMove);
		map.off('touchend', onEnd);
		map.off('touchcancel', cancel);
		map.off('movestart', cancel);
		map.off('contextmenu', onMenu);
	};
}
