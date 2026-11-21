<script context="module" lang="ts">
	interface JustGageInstance {
		destroy(): void;
		refresh(value: number): void;
	}
	interface JustGageConstructor {
		new (config: Record<string, unknown>): JustGageInstance;
	}
	// JustGage is loaded as a global script (third-party gauge library)
	declare const JustGage: JustGageConstructor;
</script>

<script lang="ts">
	import { turboHex } from '$lib/utils/colormap';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice, LiveData } from '$lib/stores/shared';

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
	let rpmShouldDisplay = false;

	let speedGauge: JustGageInstance | null = null;
	let rpmGauge: JustGageInstance | null = null;
	// Skip a gauge refresh when its rounded value is unchanged. Each refresh() kicks
	// off a 660ms Raphael needle+counter animation that forces a layout reflow every
	// frame, so redrawing to the SAME value — a stationary device, or a $LiveData tick
	// for another device — is pure waste. Real value changes still refresh.
	let lastSpeedVal: number | null = null;
	let lastRpmVal: number | null = null;
	let canShowRpm = false;
	let speedGaugeElement: HTMLDivElement | null = null;
	let rpmGaugeElement: HTMLDivElement | null = null;

	// Update RPM-gauge visibility depending on screen width
	function updateDisplayConditions() {
		if (!browser) return;
		rpmShouldDisplay = window.innerWidth > 800;
	}

	onMount(() => {
		console.log('VehicleGauges onMount');
		console.log(
			'Raphael present?',
			typeof window !== 'undefined' && (window as Window & { Raphael?: unknown }).Raphael
				? 'yes'
				: 'no'
		);
		console.log(
			'JustGage present?',
			typeof window !== 'undefined' && (window as Window & { JustGage?: unknown }).JustGage
				? 'yes'
				: 'no'
		);
		updateDisplayConditions();
		window.addEventListener('resize', updateDisplayConditions);
	});

	onDestroy(() => {
		if (browser) {
			window.removeEventListener('resize', updateDisplayConditions);
		}
		cleanupGauges();
	});

	// --- JustGage custom sectors (turbo ramp) ----------------------------------
	const justGaugeTurboRamp = {
		percents: true,
		// 1%-step Turbo sectors from the shared colormap (was a 101-entry hex literal)
		ranges: Array.from({ length: 101 }, (_, i) => ({
			color: turboHex(i / 100),
			lo: i,
			hi: Math.min(i + 1, 100)
		}))
	};

	// --- JustGage custom sectors for RPM gauge ----------------------------------
	const rpmSectors = {
		ranges: [
			{ color: '#66cc66', lo: 0, hi: 2000 }, // Normal
			{ color: '#99cc66', lo: 2000, hi: 3000 }, // Upper-Normal
			{ color: '#cccc66', lo: 3000, hi: 4000 }, // Approaching Caution
			{ color: '#ffcc00', lo: 4000, hi: 5000 }, // Caution
			{ color: '#ff9900', lo: 5000, hi: 5500 }, // Warning
			{ color: '#ff0000', lo: 5500, hi: 6000 } // Redline
		]
	};

	// --- Cleanup helper -------------------------------------------------------
	function cleanupGauges() {
		if (speedGauge) {
			speedGauge.destroy();
			speedGauge = null;
		}
		if (rpmGauge) {
			rpmGauge.destroy();
			rpmGauge = null;
		}
	}

	// --- Reactive Logic -----------------------------------------------------

	// --- Gauge handling bound to element availability ---------------------------
	function renderSpeedGauge(value: number) {
		if (!speedGaugeElement) return;
		if (!speedGauge) {
			speedGauge = new JustGage({
				id: speedGaugeElement.id,
				value,
				min: 0,
				max: 200,
				title: 'SPEED',
				label: 'km/h',
				customSectors: justGaugeTurboRamp,
				showMinMax: false,
				gaugeWidthScale: 1,
				counter: true,
				relativeGaugeSize: true,
				hideInnerShadow: true,
				pointer: true,
				pointerOptions: { toplength: 95, bottomlength: 0, bottomwidth: 2, color: '#ff0000' },
				startAngle: 150,
				endAngle: 230,
				startAnimationTime: 660,
				refreshAnimationTime: 660,
				valueFontColor: '#ffffff',
				labelFontColor: '#ffffff',
				titleFontColor: '#ffffff',
				textRenderer: (v: number) => `${v} km/h`
			});
		} else if (value !== lastSpeedVal) {
			speedGauge.refresh(value);
		}
		lastSpeedVal = value;
	}

	function renderRpmGauge(value: number) {
		if (!rpmGaugeElement) return;
		if (!rpmGauge) {
			rpmGauge = new JustGage({
				id: rpmGaugeElement.id,
				value,
				min: 0,
				max: 6000,
				title: 'RPM',
				label: '',
				showMinMax: false,
				gaugeWidthScale: 1,
				counter: true,
				relativeGaugeSize: true,
				hideInnerShadow: true,
				pointer: true,
				pointerOptions: { toplength: 95, bottomlength: 0, bottomwidth: 2, color: '#ff0000' },
				startAnimationTime: 660,
				refreshAnimationTime: 660,
				valueFontColor: '#ffffff',
				labelFontColor: '#ffffff',
				titleFontColor: '#ffffff',
				customSectors: rpmSectors
			});
		} else if (value !== lastRpmVal) {
			rpmGauge.refresh(value);
		}
		lastRpmVal = value;
	}
	// The one RPM rule, live and replay: only with the screen wide enough, the ignition on and a reading.
	function applyRpm(wide: boolean, ignitionOn: boolean, rpmVal: number | null) {
		canShowRpm = wide && ignitionOn && rpmVal !== null;
		if (canShowRpm && rpmVal !== null) renderRpmGauge(rpmVal);
	}

	// --- Main Reactive Logic Block -----------------------------------------------
	$: {
		if (speed !== null) {
			// Replay mode: drive gauge directly from prop
			renderSpeedGauge(Math.round(speed));
			applyRpm(rpmShouldDisplay, Boolean(ignition), rpm);
		} else if (followDeviceValue && liveDataValue) {
			// Live tracking mode: read from stores
			const latestPosition = Object.values(liveDataValue.positions || {}).find(
				(pos) => pos.deviceId === followDeviceValue
			);

			if (latestPosition) {
				const speedKmH = Math.round((latestPosition.speed || 0) * KNOTS_TO_KMH);
				renderSpeedGauge(speedKmH);

				const ignition = Boolean(latestPosition.attributes?.ignition);
				const rpmRaw = latestPosition.attributes?.io36 ?? latestPosition.attributes?.rpm;
				const rpmVal = typeof rpmRaw === 'number' ? rpmRaw : null;
				applyRpm(rpmShouldDisplay, ignition, rpmVal);
			}
		} else {
			cleanupGauges();
			canShowRpm = false;
		}
	}
</script>

<!-- --------------------------- MARKUP ------------------------------------- -->
<div class="gauges" class:hidden={speed === null && !$followDevice}>
	<div id="speed-gauge" bind:this={speedGaugeElement} class="gauge"></div>
	<div id="rpm-gauge" bind:this={rpmGaugeElement} class="gauge" class:hidden={!canShowRpm}></div>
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

	/* Ensure the gauge canvas fills its container */
	:global(.gauge canvas) {
		width: 100% !important;
		height: 100% !important;
	}

	/* For single gauge view */
	.hidden {
		display: none;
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

	/* Make gauge text readable on dark background */
	:global(.gauge .value),
	:global(.gauge .label),
	:global(.gauge .title) {
		fill: #ffffff !important;
		color: #ffffff !important; /* fallback for some renderers */
		text-shadow: 0 0 4px rgba(0, 0, 0, 0.8);
	}
</style>
