// The zoom of the route and drive charts: one window over a chart's x axis (km
// or time) with the gestures that move it. Wheel zooms about the pointer, two
// fingers zoom and pan, a double tap shows the whole, a drag pans, and a pointer
// held at an edge scrolls. The chart owns the window and draws it.

import { wheelPixels } from '$lib/utils/wheel';
import { WHEEL_ZOOM } from './flyby';

export type Win = [number, number];

/** [a, b] moved inside [lo, hi]; null where it covers all of it. */
export function clampWindow(a: number, b: number, lo: number, hi: number): Win | null {
	const span = b - a;
	if (span >= hi - lo) return null;
	const k = Math.max(lo, Math.min(hi - span, a));
	return [k, k + span];
}

export interface ZoomHost {
	/** The plot in client px; null while there is nothing to zoom. */
	plot(): { left: number; width: number } | null;
	/** The whole axis. */
	extent(): Win;
	/** The zoomed window; null = the whole. */
	view(): Win | null;
	set(view: Win | null): void;
	/** What is on screen while view() is null, where that is not the whole. */
	shown?(): Win;
	minSpan: number;
	/** Set while the window follows something: zooming scales that, nothing pans. */
	follow?(): ((f: number) => void) | null;
	/** The edge scroll moved the window under a held pointer, at `u` of the plot. */
	scrolled?(view: Win, u: number): void;
}

/** The pointer this close to an edge, px inside it, already scrolls. */
const EDGE_ZONE_PX = 12;
/** Cap on how far past the zone counts, in zones. */
const EDGE_OVER_MAX = 6;
/** Windows per second at the edge itself; grows linearly with the distance past the zone start. */
const EDGE_RATE = 0.25;

/** Signed scroll in windows per second for a pointer `d` px from the plot's left edge. */
function edgeRate(d: number, width: number): number {
	const over = (v: number) => Math.min(EDGE_OVER_MAX, (EDGE_ZONE_PX - v) / EDGE_ZONE_PX);
	if (d < EDGE_ZONE_PX) return -EDGE_RATE * over(d);
	if (d > width - EDGE_ZONE_PX) return EDGE_RATE * over(width - d);
	return 0;
}

/**
 * Keeps two fingers for the chart where the browser may scroll it with one
 * (touch-action: pan-y): an action for the chart's element.
 */
export function claimPinch(node: Element): { destroy(): void } {
	const claim = (e: Event) => {
		if ((e as TouchEvent).touches.length > 1) e.preventDefault();
	};
	node.addEventListener('touchmove', claim, { passive: false });
	return { destroy: () => node.removeEventListener('touchmove', claim) };
}

export function chartZoom(host: ZoomHost) {
	// Two touches: the distance between them scales the window around their
	// midpoint, the midpoint's drift pans it. Applied per move, so the place under
	// the fingers stays under the fingers.
	const touches = new Map<number, number>();
	let pinch: { d: number; x: number } | null = null;
	let lastTap = { t: 0, x: 0, y: 0 };
	let drag: { x: number; view: Win } | null = null;
	let pointerX = 0;
	let held = false;
	let edgeRaf = 0;
	let edgeLast = 0;

	const following = () => host.follow?.() ?? null;

	/** Moves `from` by `dx` px of the plot. */
	function panFrom(from: Win, dx: number): void {
		const p = host.plot();
		if (!p) return;
		const d = (dx / p.width) * (from[1] - from[0]);
		host.set(clampWindow(from[0] + d, from[1] + d, ...host.extent()));
	}

	/** Scale the window by `f` (<1 zooms in) around the place under `clientX`. */
	function zoomAt(f: number, clientX: number): void {
		const p = host.plot();
		const [lo, hi] = host.extent();
		if (!p || hi <= lo) return;
		const follow = following();
		if (follow) return follow(f);
		const u = Math.max(0, Math.min(1, (clientX - p.left) / p.width));
		const [a, b] = host.view() ?? host.shown?.() ?? [lo, hi];
		const at = a + u * (b - a);
		const span = Math.max(host.minSpan, Math.min(hi - lo, (b - a) * f));
		host.set(clampWindow(at - u * span, at - u * span + span, lo, hi));
	}

	function wheel(e: WheelEvent, factor = (dy: number) => Math.exp(dy * WHEEL_ZOOM)): void {
		const p = host.plot();
		const [lo, hi] = host.extent();
		if (!p || hi <= lo) return;
		e.preventDefault();
		const d = wheelPixels(e, p.width);
		const dx = e.shiftKey ? d.dx || d.dy : Math.abs(d.dx) > Math.abs(d.dy) ? d.dx : 0;
		if (dx) {
			const view = host.view();
			if (view && !following()) panFrom(view, dx);
			return;
		}
		zoomAt(factor(d.dy), e.clientX);
	}

	function pinchStep(): void {
		if (!pinch || touches.size < 2) return;
		const [p, q] = [...touches.values()];
		const d = Math.abs(p - q);
		const x = (p + q) / 2;
		if (pinch.d > 0 && d > 0) {
			const view = host.view();
			if (view && !following()) panFrom(view, pinch.x - x);
			zoomAt(pinch.d / d, x);
		}
		pinch = { d, x };
	}

	/** A pointer went down: 'pinch' when it is a second finger, which ends any press. */
	function down(e: PointerEvent): 'pinch' | null {
		if (e.pointerType !== 'touch') return null;
		touches.set(e.pointerId, e.clientX);
		(e.currentTarget as Element).setPointerCapture?.(e.pointerId);
		if (touches.size === 2) {
			const [p, q] = [...touches.values()];
			pinch = { d: Math.abs(p - q), x: (p + q) / 2 };
			drag = null;
			stopEdge();
		}
		if (touches.size > 1) return 'pinch';
		if (
			e.timeStamp - lastTap.t < 300 &&
			Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30
		) {
			host.set(null);
			lastTap.t = 0;
		} else lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
		return null;
	}

	/** A pan by dragging; false where there is nothing to pan. */
	function dragStart(e: PointerEvent): boolean {
		const view = host.view();
		if (!view || following()) return false;
		drag = { x: e.clientX, view };
		(e.currentTarget as Element).setPointerCapture?.(e.pointerId);
		return true;
	}

	/** A pointer moved: what of the zoom it was, or null for the chart's own use. */
	function move(e: PointerEvent): 'pinch' | 'drag' | null {
		if (touches.has(e.pointerId)) {
			touches.set(e.pointerId, e.clientX);
			if (pinch) {
				pinchStep();
				return 'pinch';
			}
		}
		if (!drag) return null;
		panFrom(drag.view, drag.x - e.clientX);
		return 'drag';
	}

	function up(e?: PointerEvent): void {
		if (e) touches.delete(e.pointerId);
		if (touches.size < 2) pinch = null;
		drag = null;
		stopEdge();
	}

	// ── Edge scroll ──────────────────────────────────────────────────────────
	// A press held at or past the plot's left or right edge scrolls a zoomed
	// window that way, so a long stretch can be followed without letting go.
	function edgeFrame(ts: number): void {
		edgeRaf = 0;
		const dt = edgeLast ? Math.min(0.1, (ts - edgeLast) / 1000) : 0;
		edgeLast = ts;
		const p = host.plot();
		const view = host.view();
		const d = p ? pointerX - p.left : 0;
		const rate = held && p && view && !following() ? edgeRate(d, p.width) : 0;
		if (!rate) {
			edgeLast = 0;
			return;
		}
		const [a, b] = view!;
		const by = rate * dt * (b - a);
		const next = clampWindow(a + by, b + by, ...host.extent());
		if (next && (next[0] !== a || next[1] !== b)) {
			host.set(next);
			host.scrolled?.(next, Math.max(0, Math.min(1, d / p!.width)));
		}
		edgeRaf = requestAnimationFrame(edgeFrame);
	}

	/** The pressed pointer is at `clientX`: scroll while that is at an edge. */
	function edge(clientX: number): void {
		pointerX = clientX;
		held = true;
		if (!edgeRaf && host.view() && !following()) edgeRaf = requestAnimationFrame(edgeFrame);
	}

	function stopEdge(): void {
		held = false;
		edgeLast = 0;
		if (edgeRaf) cancelAnimationFrame(edgeRaf);
		edgeRaf = 0;
	}

	return {
		wheel,
		zoomAt,
		down,
		move,
		dragStart,
		up,
		edge,
		reset: () => host.set(null),
		destroy: stopEdge
	};
}
