/**
 * Slide-marking over a list of rows, as in a gallery: press a row and drag over
 * the rows to mark them, which is what a row list's owner decides (onslide).
 *  - Mouse: the slide starts when the pointer leaves the row it was pressed on.
 *  - Touch: a long press starts it, so a plain vertical swipe still scrolls the
 *    list; moving before the press is held is a scroll and cancels it.
 *  - Past the scroller's top or bottom edge the scroller scrolls and the slide
 *    keeps marking (the rate grows with the distance past the zone's start, as
 *    FlyByPanel's edge scroll does).
 *  - It never selects text, and the click that ends a slide is swallowed.
 * A row is `.row[data-key]`; the sweep is every row from the one pressed to the
 * one under the pointer, in list order.
 */
export interface SlideOpts {
	isOn: (key: string) => boolean;
	/** The rows swept now (keys, in the order reached), whether they get marked, and whether the pointer is up. */
	onslide: (keys: string[], on: boolean, end: boolean) => void;
}

const HOLD_MS = 450;
/** A touch that moves this far before the hold is up is a scroll. */
const SCROLL_PX = 10;
const EDGE_ZONE_PX = 32;
const EDGE_OVER_MAX = 6;
/** Scroll rate at the zone's inner edge, px/s. */
const EDGE_RATE = 250;
const ROW = '.row[data-key]';

function scrollerOf(el: HTMLElement): HTMLElement | null {
	for (let e = el.parentElement; e; e = e.parentElement)
		if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight)
			return e;
	return null;
}

export function slideMark(node: HTMLElement, opts: SlideOpts | undefined) {
	let o = opts;
	let st: {
		touch: boolean;
		start: HTMLElement;
		x: number;
		y: number;
		x0: number;
		y0: number;
		on: boolean;
		active: boolean;
		timer: ReturnType<typeof setTimeout> | null;
		idx: number;
		keys: string[];
		raf: number;
		last: number;
		scroller: HTMLElement | null;
	} | null = null;

	const rows = () => [...node.querySelectorAll<HTMLElement>(ROW)];

	function sweep() {
		if (!st?.active) return;
		const list = rows();
		const from = list.indexOf(st.start);
		const sc = st.scroller?.getBoundingClientRect();
		const r0 = st.start.getBoundingClientRect();
		const x = Math.min(Math.max(st.x, r0.left + 1), r0.right - 1);
		const y = sc ? Math.min(Math.max(st.y, sc.top + 1), sc.bottom - 1) : st.y;
		const under = document.elementFromPoint(x, y)?.closest<HTMLElement>(ROW);
		const at = under ? list.indexOf(under) : -1;
		if (at >= 0) st.idx = at;
		if (from < 0) return;
		const step = st.idx >= from ? 1 : -1;
		const keys: string[] = [];
		for (let i = from; i !== st.idx + step; i += step) keys.push(list[i].dataset.key!);
		if (keys.join('\n') !== st.keys.join('\n')) {
			st.keys = keys;
			o?.onslide(keys, st.on, false);
		}
	}

	function edge(now: number) {
		if (!st?.active) return;
		const dt = Math.min(now - st.last, 64) / 1000;
		st.last = now;
		const sc = st.scroller;
		if (sc) {
			const r = sc.getBoundingClientRect();
			const over = (d: number) => Math.min(EDGE_OVER_MAX, (EDGE_ZONE_PX - d) / EDGE_ZONE_PX);
			let v = 0;
			if (st.y - r.top < EDGE_ZONE_PX) v = -EDGE_RATE * over(st.y - r.top);
			else if (r.bottom - st.y < EDGE_ZONE_PX) v = EDGE_RATE * over(r.bottom - st.y);
			if (v) {
				sc.scrollTop += v * dt;
				sweep();
			}
		}
		st.raf = requestAnimationFrame(edge);
	}

	const stopSelect = (e: Event) => e.preventDefault();
	let bodySelect = '';

	function activate() {
		if (!st || st.active || !o) return;
		st.active = true;
		st.on = !o.isOn(st.start.dataset.key!);
		st.scroller = scrollerOf(st.start);
		st.last = performance.now();
		bodySelect = document.body.style.userSelect;
		document.body.style.userSelect = 'none';
		window.getSelection()?.removeAllRanges();
		window.addEventListener('selectstart', stopSelect);
		navigator.vibrate?.(8);
		sweep();
		st.raf = requestAnimationFrame(edge);
	}

	function finish(cancelled: boolean) {
		window.removeEventListener('pointermove', move);
		window.removeEventListener('pointerup', up);
		window.removeEventListener('pointercancel', cancel);
		const s = st;
		st = null;
		if (!s) return;
		if (s.timer) clearTimeout(s.timer);
		if (!s.active) return;
		cancelAnimationFrame(s.raf);
		window.removeEventListener('selectstart', stopSelect);
		document.body.style.userSelect = bodySelect;
		o?.onslide(cancelled ? [] : s.keys, s.on, true);
		if (!cancelled) {
			// The click that follows the pointer-up belongs to the slide, not to a row.
			const swallow = (e: Event) => {
				e.preventDefault();
				e.stopPropagation();
			};
			window.addEventListener('click', swallow, { capture: true, once: true });
			setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 80);
		}
	}

	function move(e: PointerEvent) {
		if (!st) return;
		st.x = e.clientX;
		st.y = e.clientY;
		if (!st.active) {
			if (st.touch) {
				if (Math.hypot(st.x - st.x0, st.y - st.y0) > SCROLL_PX) finish(true);
			} else if (document.elementFromPoint(st.x, st.y)?.closest(ROW) !== st.start) activate();
		}
		if (st?.active) sweep();
	}
	const up = () => finish(false);
	const cancel = () => finish(true);

	function down(e: PointerEvent) {
		const start = (e.target as Element).closest<HTMLElement>(ROW);
		if (!o || !start || st || e.button !== 0 || !e.isPrimary) return;
		const touch = e.pointerType !== 'mouse';
		st = {
			touch,
			start,
			x: e.clientX,
			y: e.clientY,
			x0: e.clientX,
			y0: e.clientY,
			on: true,
			active: false,
			timer: touch ? setTimeout(activate, HOLD_MS) : null,
			idx: rows().indexOf(start),
			keys: [],
			raf: 0,
			last: 0,
			scroller: null
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
	}

	// Registered up front and not passive: a touch that has not scrolled yet can still be held back.
	const touchmove = (e: TouchEvent) => {
		if (st?.active) e.preventDefault();
	};
	// Android's long-press menu would take the press.
	const menu = (e: Event) => {
		if (st?.touch) e.preventDefault();
	};
	node.addEventListener('pointerdown', down);
	node.addEventListener('touchmove', touchmove, { passive: false });
	node.addEventListener('contextmenu', menu);

	return {
		update(next: SlideOpts | undefined) {
			o = next;
		},
		destroy() {
			finish(true);
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('touchmove', touchmove);
			node.removeEventListener('contextmenu', menu);
		}
	};
}
