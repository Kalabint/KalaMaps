<script lang="ts">
	import { noticeClear } from '$lib/notices/place';
	import { turboHex } from '$lib/utils/colormap';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { onMount, onDestroy, tick } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice, LiveData } from '$lib/stores/shared';
	import { deviceInfo, followedLive } from '$lib/stores/deviceInfo';
	import { ENGINE_ATTRS } from '$lib/shared/engineAttrs';
	import { RPM_DIAL_START, rpmDialStep, type RpmSample } from '$lib/utils/rpmDial';
	import Dial from './Dial.svelte';
	import { isMobile } from '$lib/stores/ui';
	import { cardNode } from '$lib/stores/cardDismissed';
	import { gaugeLift } from '$lib/utils/cardPlacement';

	// Optional prop: when set, drives the gauge directly (replay mode).
	// When null/undefined the component falls back to the live-tracking stores.
	export let speed: number | null = null;
	// Replay mode's engine sample at the playhead: its own fix time (epoch ms; null:
	// no sample there), and what it sent (null: not sent).
	export let time: number | null = null;
	export let rpm: number | null = null;
	export let ignition: boolean | null = null;

	// --- Reactive store values -------------------------------------------------
	$: followDeviceValue = $followDevice;
	$: liveDataValue = $LiveData;

	// --- Component state -------------------------------------------------------
	/** Nothing is drawn on the server: a dial runs up from zero once it is in the browser. */
	let mounted = false;
	let rpmShouldDisplay = false;

	// What each dial shows; null until it has had a reading. The RPM dial keeps its last one
	// while hidden.
	let speedShown: number | null = null;
	let rpmShown: number | null = null;
	let canShowRpm = false;
	let dial = RPM_DIAL_START;
	/** Whose samples `dial` holds: the replay's, or one followed device's. */
	let dialSource: string | null = null;

	// Update RPM-gauge visibility depending on screen width
	function updateDisplayConditions() {
		if (!browser) return;
		rpmShouldDisplay = window.innerWidth > 800;
	}

	// --- Clear of the device card -------------------------------------------------
	/** A phone's card is as wide as the map, so the gauges stand on it. A desktop's is at the
	 *  side and the gauges have one place; what stands there without them keeps clear too. */

	/** What the group must not cover on its way up: the top bar and the map's buttons. */
	const BLOCKERS =
		'.sidebar-header, .strip, .maplibregl-ctrl-top-left > *, .maplibregl-ctrl-top-right > *';
	/** Where the group and its box (the slot) do not fit: the box says less, then the dials go. */
	const TIGHT = ['', 'short', 'box'];
	let row: HTMLDivElement;
	/** px above the resting place; null: no room, not drawn. */
	let lift: number | null = 0;
	/** No live gauges: the group holds the box alone. */
	$: alone = speed === null && !$followedLive;

	function place() {
		if (!row) return;
		delete row.dataset.tight;
		const box = row.querySelector<HTMLElement>(':scope > :not(.gauge)');
		if (box) box.style.translate = box.style.visibility = '';
		lift = 0;
		const card = $cardNode;
		const map = row.offsetParent;
		// A desktop's dials stay put: only the box, or the group without dials, moves.
		const still = !$isMobile && !alone;
		if (!card || !map || !row.offsetHeight || (still && !box)) return;
		const area = map.getBoundingClientRect();
		const blockers = [...document.querySelectorAll(BLOCKERS)].map((e) => e.getBoundingClientRect());
		let up: number | null = 0;
		// The last one takes the dials away, which a desktop's never leave.
		for (const tight of TIGHT.slice(0, !box ? 1 : still ? 2 : 3)) {
			if (tight) row.dataset.tight = tight;
			// offsetTop and offsetLeft leave the group's own lift out.
			const home = still
				? box!.getBoundingClientRect()
				: {
						left: area.left + row.offsetLeft,
						top: area.top + row.offsetTop,
						right: area.left + row.offsetLeft + row.offsetWidth,
						bottom: area.top + row.offsetTop + row.offsetHeight
					};
			up = gaugeLift(home, card.getBoundingClientRect(), blockers, area.top);
			if (up !== null) break;
		}
		if (!still) lift = up;
		else if (up === null) box!.style.visibility = 'hidden';
		else if (up) box!.style.translate = `0 ${-up}px`;
	}

	/** Follows the card: its size, its place in the wrapper and a drag (its style). */
	function watchCard(card: HTMLElement | null) {
		unwatch();
		if (!card || !row) return place();
		const sizes = new ResizeObserver(place);
		for (const el of [card, card.parentElement, row, row.offsetParent]) if (el) sizes.observe(el);
		const moves = new MutationObserver(place);
		moves.observe(card, { attributes: true, attributeFilter: ['style'] });
		// A card gliding to another place changes neither its size nor its style.
		card.addEventListener('transitionend', place);
		unwatch = () => {
			card.removeEventListener('transitionend', place);
			sizes.disconnect();
			moves.disconnect();
			unwatch = () => {};
		};
		place();
	}
	let unwatch = () => {};

	$: if (mounted) watchCard($cardNode);
	// The map's buttons and the route strip arrive on their own time: looked at with each fix,
	// and when the dials come or go, which decides what moves.
	$: if (mounted && liveDataValue && alone !== undefined) tick().then(place);

	onMount(() => {
		mounted = true;
		updateDisplayConditions();
		window.addEventListener('resize', updateDisplayConditions);
	});

	onDestroy(() => {
		unwatch();
		if (browser) {
			window.removeEventListener('resize', updateDisplayConditions);
		}
	});

	// --- Speed sectors (turbo ramp), percent of the scale ----------------------
	// 1%-step Turbo sectors from the shared colormap
	const speedSectors = Array.from({ length: 101 }, (_, i) => ({
		color: turboHex(i / 100),
		lo: i,
		hi: Math.min(i + 1, 100)
	}));

	// --- RPM sectors ------------------------------------------------------------
	const rpmSectors = [
		{ color: '#66cc66', lo: 0, hi: 2000 }, // Normal
		{ color: '#99cc66', lo: 2000, hi: 3000 }, // Upper-Normal
		{ color: '#cccc66', lo: 3000, hi: 4000 }, // Approaching Caution
		{ color: '#ffcc00', lo: 4000, hi: 5000 }, // Caution
		{ color: '#ff9900', lo: 5000, hi: 5500 }, // Warning
		{ color: '#ff0000', lo: 5500, hi: 6000 } // Redline
	];

	// The RPM rule is rpmDial's; the screen width only decides what is drawn.
	function applyRpm(source: string | null, sample: RpmSample | null, wide: boolean) {
		if (source !== dialSource) dial = RPM_DIAL_START;
		dialSource = source;
		if (sample) dial = rpmDialStep(dial, sample, source !== 'replay');
		canShowRpm = wide && dial.show;
		if (dial.show) rpmShown = dial.rpm;
	}

	// --- Main Reactive Logic Block -----------------------------------------------
	$: if (mounted) {
		if (speed !== null) {
			// Replay mode: drive gauge directly from prop
			speedShown = Math.round(speed);
			const sample = time === null ? null : { t: time, rpm, ignition };
			applyRpm(sample && 'replay', sample, rpmShouldDisplay);
		} else if (followDeviceValue && liveDataValue) {
			// Live tracking mode: read from stores
			const latestPosition = liveDataValue.positions?.[followDeviceValue];

			let sample: RpmSample | null = null;
			if (latestPosition) {
				speedShown = Math.round((latestPosition.speed || 0) * KNOTS_TO_KMH);

				const attrs = latestPosition.attributes;
				const [io, name] = ENGINE_ATTRS.rpm;
				const rpmRaw = attrs?.[io] ?? attrs?.[name];
				sample = {
					t: Date.parse(latestPosition.fixTime ?? ''),
					rpm: typeof rpmRaw === 'number' ? rpmRaw : null,
					// not in every fix: the last one sent stands
					ignition: $deviceInfo.byDevice[followDeviceValue]?.ignition ?? null
				};
			}
			applyRpm(`device ${followDeviceValue}`, sample, rpmShouldDisplay);
		} else {
			speedShown = rpmShown = null;
			applyRpm(null, null, rpmShouldDisplay);
		}
	}
</script>

<!-- --------------------------- MARKUP ------------------------------------- -->
<!-- `live` (the followed vehicle's gauges are up): the card makes room by it.
     The speed gauge comes last: it keeps the corner, whether or not the other one is up. -->
<div
	class="gauges"
	class:live={speed === null && $followedLive}
	class:hidden={speed === null && !$followedLive}
	class:no-room={lift === null}
	style:translate={lift ? `0 ${-lift}px` : undefined}
	bind:this={row}
	use:noticeClear
>
	<!-- A box that belongs to the gauges: left of them in a row, on top where stacked. -->
	<slot />
	<div id="rpm-gauge" class="gauge" class:away={!canShowRpm}>
		{#if rpmShown !== null}
			<Dial value={rpmShown} max={6000} text={rpmShown.toFixed(0)} sectors={rpmSectors} />
		{/if}
	</div>
	<div id="speed-gauge" class="gauge">
		{#if speedShown !== null}
			<Dial
				value={speedShown}
				max={200}
				text="{speedShown} km/h"
				label="km/h"
				sectors={speedSectors}
				percents
			/>
		{/if}
	</div>
</div>

<style>
	.gauges {
		position: absolute;
		bottom: 30px;
		right: 20px;
		display: flex;
		align-items: flex-end;
		gap: 1rem;
		z-index: 500;
		pointer-events: none;
	}

	@media (width < 1024px) {
		.gauges {
			bottom: 72px;
		}
	}

	.gauge {
		width: 200px;
		height: 200px;
		background: rgba(0, 0, 0, 0.7);
		border-radius: 50%;
		box-shadow: 0 0 15px rgba(0, 0, 0, 0.8);
		pointer-events: auto;
		overflow: hidden;
	}

	/* Shift the SVG upwards to align the gauge arc with the top of the container */
	:global(.gauge svg) {
		transform: translateY(-15%);
	}

	/* A low window (a phone held sideways): small, and left of the map's buttons. */
	@media (max-height: 500px) {
		.gauges {
			--edge: 56px;
			right: var(--edge);
		}
		.gauge {
			--dial-max: 130px;
			width: 130px;
			height: 130px;
		}
	}

	/* Two dials beside the column and the device card, which ends at 810px: 8px to it,
	   8px between them and the edge leave this much for each. By the width alone, so
	   nothing that opens resizes them. */
	@media (1024px <= width < 1366px) {
		:global(.page-container:has(> .sidebar)) .gauges {
			gap: 0.5rem;
		}
		:global(.page-container:has(> .sidebar)) .gauge {
			--side: min(var(--dial-max, 160px), (100vw - 826px - var(--edge, 20px)) / 2);
			width: var(--side);
			height: var(--side);
		}
		/* No room for the box beside the card: it stands on the dials. */
		:global(.page-container:has(> .sidebar)) .gauges:not(.hidden) > :global(:not(.gauge)) {
			position: absolute;
			right: 0;
			bottom: calc(100% + 0.5rem);
		}
	}
	/* Nor here, once the second dial is up. */
	@media (1366px <= width < 1480px) {
		:global(.page-container:has(> .sidebar))
			.gauges:has(> #rpm-gauge:not(.away))
			> :global(:not(.gauge)) {
			position: absolute;
			right: 0;
			bottom: calc(100% + 0.5rem);
		}
	}

	/* Out of sight but measured, so it comes back when there is room. */
	.no-room {
		visibility: hidden;
	}

	/* No followed vehicle with gauges: the box alone keeps the corner. */
	.hidden > .gauge,
	.gauges:global([data-tight='box']) > .gauge {
		display: none;
	}
	/* Out of the row but still rendered, so a returning dial moves on from its last value */
	.away {
		position: absolute;
		visibility: hidden;
	}
	/* removed .single-gauge-container, unified layout */
	/* .single-gauge-container {
    position: absolute;
    bottom: 20px;
    right: 20px;
    z-index: 10;
  }
  
  /* Responsive adjustments */
	@media (max-width: 768px) {
		.gauges {
			flex-direction: column;
			gap: 0.5rem;
		}

		.gauge {
			width: 150px;
			height: 150px;
		}
	}

	@media (max-width: 480px) {
		.gauge {
			width: 130px;
			height: 130px;
		}
	}
</style>
