<script lang="ts">
	import { turboHex } from '$lib/utils/colormap';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice, LiveData } from '$lib/stores/shared';
	import Dial from './Dial.svelte';

	// Optional prop: when set, drives the gauge directly (replay mode).
	// When null/undefined the component falls back to the live-tracking stores.
	export let speed: number | null = null;
	// Replay mode's engine state at the playhead (null: no sample there).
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

	// Update RPM-gauge visibility depending on screen width
	function updateDisplayConditions() {
		if (!browser) return;
		rpmShouldDisplay = window.innerWidth > 800;
	}

	onMount(() => {
		mounted = true;
		updateDisplayConditions();
		window.addEventListener('resize', updateDisplayConditions);
	});

	onDestroy(() => {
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

	// The one RPM rule, live and replay: only with the screen wide enough, the ignition on and a reading.
	function applyRpm(wide: boolean, ignitionOn: boolean, rpmVal: number | null) {
		canShowRpm = wide && ignitionOn && rpmVal !== null;
		if (canShowRpm) rpmShown = rpmVal;
	}

	// --- Main Reactive Logic Block -----------------------------------------------
	$: if (mounted) {
		if (speed !== null) {
			// Replay mode: drive gauge directly from prop
			speedShown = Math.round(speed);
			applyRpm(rpmShouldDisplay, Boolean(ignition), rpm);
		} else if (followDeviceValue && liveDataValue) {
			// Live tracking mode: read from stores
			const latestPosition = liveDataValue.positions?.[followDeviceValue];

			if (latestPosition) {
				speedShown = Math.round((latestPosition.speed || 0) * KNOTS_TO_KMH);

				const ignition = Boolean(latestPosition.attributes?.ignition);
				const rpmRaw = latestPosition.attributes?.io36 ?? latestPosition.attributes?.rpm;
				const rpmVal = typeof rpmRaw === 'number' ? rpmRaw : null;
				applyRpm(rpmShouldDisplay, ignition, rpmVal);
			}
		} else {
			speedShown = rpmShown = null;
			canShowRpm = false;
		}
	}
</script>

<!-- --------------------------- MARKUP ------------------------------------- -->
<div class="gauges" class:hidden={speed === null && !$followDevice}>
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
	<div id="rpm-gauge" class="gauge" class:away={!canShowRpm}>
		{#if rpmShown !== null}
			<Dial value={rpmShown} max={6000} text={rpmShown.toFixed(0)} sectors={rpmSectors} />
		{/if}
	</div>
</div>

<style>
	.gauges {
		position: absolute;
		bottom: 60px;
		right: 20px;
		display: flex;
		gap: 1rem;
		z-index: 500;
		pointer-events: none;
	}

	@media (max-width: 1023px) {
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

	/* For single gauge view */
	.hidden {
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
