<!--
  A sheet over the bottom menu on a phone: the statistics tools, the settings
  pages. Positioned against the nearest positioned ancestor, flush on the 56px
  bar (bottom: 56px); scrolls when its content is taller than the space above.
  On touch it swipes down to close: see swipeDown below.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { fly } from 'svelte/transition';

	let { onclose, children }: { onclose: () => void; children: Snippet } = $props();

	let sheetEl: HTMLDivElement;

	// Close on tap/click outside the sheet. pointerdown, not click: the click
	// that OPENED the sheet finishes bubbling after mount and would close it
	// again immediately, while its pointerdown fired before the listener existed.
	// The bottom bar does NOT count as outside: the sheet is its extension, and
	// the bar's item TOGGLES the sheet: an outside-close on its pointerdown would
	// race the toggle and net to "re-open" instead of "close".
	/** Release past this share of the sheet's height, or faster than FLICK px/ms, closes. */
	const CLOSE_SHARE = 0.3;
	const FLICK = 0.6;
	/** A touch moving this far down is a drag, so a tap or a small wobble is not. */
	const DRAG_PX = 8;

	/**
	 * Touch swipe-down to close. The drag follows the finger (translateY); a short
	 * one springs back. A touch that starts in content scrolled below its top is a
	 * scroll, never a drag: the sheet itself and any scroller inside it count.
	 */
	function swipeDown(node: HTMLElement) {
		let y0 = 0;
		let t0 = 0;
		let dy = 0;
		let live = false;
		let dragging = false;
		const scrolledAway = (from: EventTarget | null): boolean => {
			for (let e = from as HTMLElement | null; e; e = e.parentElement) {
				if (e.scrollTop > 0) return true;
				if (e === node) break;
			}
			return false;
		};
		const start = (e: TouchEvent) => {
			live = e.touches.length === 1 && !scrolledAway(e.target);
			dragging = false;
			dy = 0;
			y0 = e.touches[0].clientY;
			t0 = e.timeStamp;
		};
		const move = (e: TouchEvent) => {
			if (!live) return;
			dy = e.touches[0].clientY - y0;
			if (!dragging) {
				if (dy < -DRAG_PX) live = false; // upwards: a scroll
				if (dy < DRAG_PX) return;
				dragging = true;
				node.style.transition = 'none';
			}
			e.preventDefault();
			node.style.transform = `translateY(${Math.max(dy, 0)}px)`;
		};
		const end = (e: TouchEvent) => {
			if (!dragging) return;
			dragging = false;
			live = false;
			const fast = dy / Math.max(e.timeStamp - t0, 1) > FLICK;
			if (fast || dy > node.offsetHeight * CLOSE_SHARE) {
				onclose();
				return;
			}
			node.style.transition = 'transform 160ms ease-out';
			node.style.transform = '';
		};
		node.addEventListener('touchstart', start, { passive: true });
		node.addEventListener('touchmove', move, { passive: false });
		node.addEventListener('touchend', end);
		node.addEventListener('touchcancel', end);
		return {
			destroy() {
				node.removeEventListener('touchstart', start);
				node.removeEventListener('touchmove', move);
				node.removeEventListener('touchend', end);
				node.removeEventListener('touchcancel', end);
			}
		};
	}

	onMount(() => {
		const onPointerDown = (e: PointerEvent) => {
			const t = e.target as Element;
			if (sheetEl && !sheetEl.contains(t) && !t.closest('.bottom-menu')) onclose();
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		onclose();
	}}
/>

<div
	class="menu-sheet km-scroll"
	bind:this={sheetEl}
	use:swipeDown
	transition:fly={{ y: 24, duration: 180 }}
>
	<div class="grab" aria-hidden="true"></div>
	{@render children()}
</div>

<style>
	.menu-sheet {
		position: absolute;
		bottom: 56px;
		left: 0;
		right: 0;
		z-index: 1000; /* same layer as the bar's account popup, above map controls */
		box-sizing: border-box;
		/* dvh like .app-layout: on a phone 100vh counts the browser toolbars as
		   page, so a long sheet ran past the top of the layout and did not scroll
		   itself. contain: the end of the list does not scroll the page on. */
		max-height: calc(100vh - 56px - 48px);
		max-height: calc(100dvh - 56px - 48px);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 6px 16px 6px;
		background-color: var(--km-surface-sunk);
		border: 1px solid var(--km-divider-soft);
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		box-shadow: 0 -6px 20px var(--km-shadow-45);
	}
	.grab {
		width: 36px;
		height: 4px;
		margin: 0 auto 8px;
		border-radius: 2px;
		background: var(--km-border-strong);
	}
</style>
