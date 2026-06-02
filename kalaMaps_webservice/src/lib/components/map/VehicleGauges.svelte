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
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice, LiveData } from '$lib/stores/shared';

	// Optional prop: when set, drives the gauge directly (replay mode).
	// When null/undefined the component falls back to the live-tracking stores.
	export let speed: number | null = null;

	// --- Reactive store values -------------------------------------------------
	$: followDeviceValue = $followDevice;
	$: liveDataValue = $LiveData;

	// --- Component state -------------------------------------------------------
	let rpmShouldDisplay = false;

	let speedGauge: JustGageInstance | null = null;
	let rpmGauge: JustGageInstance | null = null;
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
		ranges: [
			{ color: '#30123b', lo: 0, hi: 1 },
			{ color: '#33184a', lo: 1, hi: 2 },
			{ color: '#36215f', lo: 2, hi: 3 },
			{ color: '#38276d', lo: 3, hi: 4 },
			{ color: '#3b2f80', lo: 4, hi: 5 },
			{ color: '#3d358b', lo: 5, hi: 6 },
			{ color: '#3f3e9c', lo: 6, hi: 7 },
			{ color: '#4143a7', lo: 7, hi: 8 },
			{ color: '#424bb5', lo: 8, hi: 9 },
			{ color: '#4454c3', lo: 9, hi: 10 },
			{ color: '#4559cb', lo: 10, hi: 11 },
			{ color: '#4661d6', lo: 11, hi: 12 },
			{ color: '#4666dd', lo: 12, hi: 13 },
			{ color: '#476ee6', lo: 13, hi: 14 },
			{ color: '#4773eb', lo: 14, hi: 15 },
			{ color: '#477bf2', lo: 15, hi: 16 },
			{ color: '#4680f6', lo: 16, hi: 17 },
			{ color: '#4687fb', lo: 17, hi: 18 },
			{ color: '#448ffe', lo: 18, hi: 19 },
			{ color: '#4294ff', lo: 19, hi: 20 },
			{ color: '#3e9bfe', lo: 20, hi: 21 },
			{ color: '#3ba0fd', lo: 21, hi: 22 },
			{ color: '#37a8fa', lo: 22, hi: 23 },
			{ color: '#33adf7', lo: 23, hi: 24 },
			{ color: '#2eb4f2', lo: 24, hi: 25 },
			{ color: '#28bceb', lo: 25, hi: 26 },
			{ color: '#25c0e7', lo: 26, hi: 27 },
			{ color: '#20c7df', lo: 27, hi: 28 },
			{ color: '#1ecbda', lo: 28, hi: 29 },
			{ color: '#1ad2d2', lo: 29, hi: 30 },
			{ color: '#19d5cd', lo: 30, hi: 31 },
			{ color: '#18dbc5', lo: 31, hi: 32 },
			{ color: '#18dec0', lo: 32, hi: 33 },
			{ color: '#19e3b9', lo: 33, hi: 34 },
			{ color: '#1de7b2', lo: 34, hi: 35 },
			{ color: '#20eaac', lo: 35, hi: 36 },
			{ color: '#27eea4', lo: 36, hi: 37 },
			{ color: '#2cf09e', lo: 37, hi: 38 },
			{ color: '#35f394', lo: 38, hi: 39 },
			{ color: '#3cf58e', lo: 39, hi: 40 },
			{ color: '#46f884', lo: 40, hi: 41 },
			{ color: '#4ef97d', lo: 41, hi: 42 },
			{ color: '#59fb73', lo: 42, hi: 43 },
			{ color: '#65fd69', lo: 43, hi: 44 },
			{ color: '#6dfe62', lo: 44, hi: 45 },
			{ color: '#79fe59', lo: 45, hi: 46 },
			{ color: '#80ff53', lo: 46, hi: 47 },
			{ color: '#8bff4b', lo: 47, hi: 48 },
			{ color: '#92ff47', lo: 48, hi: 49 },
			{ color: '#9cfe40', lo: 49, hi: 50 },
			{ color: '#a4fc3c', lo: 50, hi: 51 },
			{ color: '#a9fb39', lo: 51, hi: 52 },
			{ color: '#b1f936', lo: 52, hi: 53 },
			{ color: '#b7f735', lo: 53, hi: 54 },
			{ color: '#bef434', lo: 54, hi: 55 },
			{ color: '#c3f134', lo: 55, hi: 56 },
			{ color: '#cbed34', lo: 56, hi: 57 },
			{ color: '#d0ea34', lo: 57, hi: 58 },
			{ color: '#d7e535', lo: 58, hi: 59 },
			{ color: '#dde037', lo: 59, hi: 60 },
			{ color: '#e1dd37', lo: 60, hi: 61 },
			{ color: '#e7d739', lo: 61, hi: 62 },
			{ color: '#ebd339', lo: 62, hi: 63 },
			{ color: '#efcd3a', lo: 63, hi: 64 },
			{ color: '#f2c93a', lo: 64, hi: 65 },
			{ color: '#f6c33a', lo: 65, hi: 66 },
			{ color: '#f8be39', lo: 66, hi: 67 },
			{ color: '#fbb838', lo: 67, hi: 68 },
			{ color: '#fcb136', lo: 68, hi: 69 },
			{ color: '#fdac34', lo: 69, hi: 70 },
			{ color: '#fea431', lo: 70, hi: 71 },
			{ color: '#fe9e2f', lo: 71, hi: 72 },
			{ color: '#fe962b', lo: 72, hi: 73 },
			{ color: '#fe9029', lo: 73, hi: 74 },
			{ color: '#fc8725', lo: 74, hi: 75 },
			{ color: '#fb7e21', lo: 75, hi: 76 },
			{ color: '#f9781e', lo: 76, hi: 77 },
			{ color: '#f76f1a', lo: 77, hi: 78 },
			{ color: '#f56918', lo: 78, hi: 79 },
			{ color: '#f26014', lo: 79, hi: 80 },
			{ color: '#f05b12', lo: 80, hi: 81 },
			{ color: '#ec530f', lo: 81, hi: 82 },
			{ color: '#ea4e0d', lo: 82, hi: 83 },
			{ color: '#e5470b', lo: 83, hi: 84 },
			{ color: '#e14109', lo: 84, hi: 85 },
			{ color: '#dd3d08', lo: 85, hi: 86 },
			{ color: '#d83706', lo: 86, hi: 87 },
			{ color: '#d43305', lo: 87, hi: 88 },
			{ color: '#ce2d04', lo: 88, hi: 89 },
			{ color: '#ca2a04', lo: 89, hi: 90 },
			{ color: '#c32503', lo: 90, hi: 91 },
			{ color: '#be2102', lo: 91, hi: 92 },
			{ color: '#b71d02', lo: 92, hi: 93 },
			{ color: '#af1801', lo: 93, hi: 94 },
			{ color: '#a91601', lo: 94, hi: 95 },
			{ color: '#a11201', lo: 95, hi: 96 },
			{ color: '#9b0f01', lo: 96, hi: 97 },
			{ color: '#920b01', lo: 97, hi: 98 },
			{ color: '#8b0902', lo: 98, hi: 99 },
			{ color: '#810602', lo: 99, hi: 100 },
			{ color: '#7a0403', lo: 100, hi: 100 }
		]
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
		} else {
			speedGauge.refresh(value);
		}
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
		} else {
			rpmGauge.refresh(value);
		}
	}
	// --- Main Reactive Logic Block -----------------------------------------------
	$: {
		if (speed !== null) {
			// Replay mode: drive gauge directly from prop
			renderSpeedGauge(Math.round(speed));
			canShowRpm = false;
		} else if (followDeviceValue && liveDataValue) {
			// Live tracking mode: read from stores
			const latestPosition = Object.values(liveDataValue.positions || {}).find(
				(pos) => pos.deviceId === followDeviceValue
			);

			if (latestPosition) {
				const speedKmH = Math.round((latestPosition.speed || 0) * 1.852);
				renderSpeedGauge(speedKmH);

				const ignition = Boolean(latestPosition.attributes?.ignition);
				const rpmRaw = latestPosition.attributes?.io36 ?? latestPosition.attributes?.rpm;
				const rpmVal = typeof rpmRaw === 'number' ? rpmRaw : null;
				canShowRpm = rpmShouldDisplay && ignition && rpmVal !== null;

				if (canShowRpm && rpmVal !== null) {
					renderRpmGauge(rpmVal);
				}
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
