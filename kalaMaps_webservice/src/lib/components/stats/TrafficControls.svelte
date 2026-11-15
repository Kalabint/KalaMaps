<!--
  The Traffic map overlay's controls, under its row in the Layers panel: the
  aggregate, the time player with the cached-bins line under its slider, the
  colour mode, the speed band, the braking/acceleration threshold and 3D. The
  filters are the h3HeatmapStore stores; the player and the cached bins are the
  mounted overlay's (trafficLayer.ts), so closing the panel stops neither.
-->
<script lang="ts">
	import { get } from 'svelte/store';
	import {
		accelThresh,
		collapseMode,
		colorMode,
		extruded,
		selectedTimeBin,
		speedCeil,
		speedFloor,
		type ColorMode
	} from '$lib/stores/h3HeatmapStore';
	import type { TrafficState } from '$lib/utils/trafficLayer';

	let {
		h3Mode,
		view = null,
		ontoggleplay
	}: {
		/** Week (exact hour-of-week) exists only in heavy ingest mode: light has no day-of-week dimension. */
		h3Mode: 'heavy' | 'light';
		view?: TrafficState | null;
		ontoggleplay: () => void;
	} = $props();

	const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const DAY_KEYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
	const COLORS: { mode: ColorMode; label: string; title?: string }[] = [
		{ mode: 'speed', label: 'Speed P50' },
		{ mode: 'spread', label: 'Spread', title: 'P90−P50: speed inconsistency' },
		{ mode: 'density', label: 'Density' },
		{
			mode: 'brake',
			label: 'Braking',
			title: 'Share of driving time decelerating harder than 2.5 m/s²: junction/roundabout detector'
		},
		{
			mode: 'accel',
			label: 'Accel',
			title:
				'Share of driving time accelerating harder than the threshold: the symmetric twin of Braking'
		}
	];

	// Week mode: the bin is day * 24 + hour.
	let day = $derived(Math.floor($selectedTimeBin / 24));
	let hour = $derived($selectedTimeBin % 24);
	const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

	// Speed band and threshold sliders: live during the drag (label), into the store on release.
	let floorInput = $state(get(speedFloor));
	let ceilInput = $state(get(speedCeil));
	let threshInput = $state(get(accelThresh));

	let loaded = $derived(view?.loaded ?? []);
	let week = $derived($collapseMode === 'none' && loaded.length === 168);
	let loadedCount = $derived(
		week ? DAYS.filter((_, d) => loaded[d * 24 + hour]).length : loaded.filter(Boolean).length
	);

	let canvas: HTMLCanvasElement | null = $state(null);
	// The cached bins under the hour slider; in Week the 7 days at the hour shown.
	$effect(() => {
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		canvas.width = canvas.offsetWidth || 208;
		const w = canvas.width;
		const h = canvas.height;
		ctx.fillStyle = '#2e2e2e';
		ctx.fillRect(0, 0, w, h);
		if (week) {
			for (let d = 0; d < 7; d++) {
				const cached = loaded[d * 24 + hour];
				const x1 = Math.floor((d / 7) * w);
				const x2 = Math.floor(((d + 1) / 7) * w) - 1;
				ctx.fillStyle = d === day ? '#5a9ef0' : cached ? '#3a6ea8' : '#2e2e2e';
				if (cached || d === day) ctx.fillRect(x1, 0, Math.max(1, x2 - x1), h);
			}
			return;
		}
		const total = loaded.length;
		ctx.fillStyle = '#3a6ea8';
		for (let i = 0; i < total; i++) {
			if (!loaded[i]) continue;
			const x1 = Math.floor((i / total) * w);
			const x2 = Math.floor(((i + 1) / total) * w);
			ctx.fillRect(x1, 0, Math.max(1, x2 - x1), h);
		}
	});

	const value = (e: Event) => Number((e.currentTarget as HTMLInputElement).value);
</script>

<div class="traffic-controls">
	<div class="fld">
		<span>Aggregate</span>
		<div class="btn-group">
			{#if h3Mode === 'heavy'}
				<button
					class="btn"
					class:active={$collapseMode === 'none'}
					onclick={() => collapseMode.set('none')}
					title="Hour of day per day of week">Week</button
				>
			{/if}
			<button
				class="btn"
				class:active={$collapseMode === 'day'}
				onclick={() => collapseMode.set('day')}
				title="Average across all days per hour">24h avg</button
			>
			<button
				class="btn"
				class:active={$collapseMode === 'all'}
				onclick={() => collapseMode.set('all')}
				title="All time: total aggregate">All</button
			>
		</div>
	</div>

	{#if $collapseMode !== 'all'}
		<div class="fld">
			<div class="time-row">
				<span class="section-label">
					{#if $collapseMode === 'none'}
						<span class="value-label">{DAYS[day]}</span>
						<span class="sep"> · </span>
						<span class="value-label">{hh(hour)}</span>
					{:else}
						<span class="value-label">{hh($selectedTimeBin)}</span>
						<span class="avg"> avg</span>
					{/if}
				</span>
				<button
					class="play-btn"
					class:playing={view?.playing}
					onclick={ontoggleplay}
					title={view?.playing ? 'Pause' : 'Play'}
				>
					{#if view?.playing}⏸{:else}▶{/if}
				</button>
			</div>

			{#if $collapseMode === 'none'}
				<div class="slider-wrap">
					<input
						type="range"
						min="0"
						max="6"
						value={day}
						oninput={(e) => selectedTimeBin.set(value(e) * 24 + hour)}
						class="track-input"
						aria-label="Day of week"
					/>
				</div>
				<div class="day-tick-row">
					{#each DAY_KEYS as k, i (i)}
						<span class="day-tick" class:active={day === i}>{k}</span>
					{/each}
				</div>
			{/if}

			<div class="slider-wrap">
				<canvas bind:this={canvas} width={208} height={14} class="track-canvas"></canvas>
				<input
					type="range"
					min="0"
					max="23"
					value={hour}
					oninput={(e) => selectedTimeBin.set(($collapseMode === 'none' ? day * 24 : 0) + value(e))}
					class="track-input"
					aria-label="Hour of day"
				/>
			</div>
			<div class="cache-label">
				{#if $collapseMode === 'none'}
					{loadedCount} / 7 days cached at {hh(hour)}
				{:else}
					{loadedCount} / 24 bins cached
				{/if}
				{#if view && view.prefetching > 0}
					<span class="prefetch-dot" title="{view.prefetching} tiles loading"></span>
				{/if}
			</div>
		</div>
	{/if}

	<div class="fld">
		<span>Color</span>
		<div class="btn-group">
			{#each COLORS as c (c.mode)}
				<button
					class="btn"
					class:active={$colorMode === c.mode}
					onclick={() => colorMode.set(c.mode)}
					title={c.title}>{c.label}</button
				>
			{/each}
		</div>
	</div>

	<!-- speed band: height counts only time spent moving inside [floor, ceil] km/h -->
	<div class="fld">
		<span>Speed band</span>
		<div class="floor-row">
			<input
				type="range"
				min="0"
				max="200"
				step="1"
				bind:value={floorInput}
				onchange={() => {
					if (floorInput > ceilInput) ceilInput = floorInput;
					speedFloor.set(floorInput);
					speedCeil.set(ceilInput);
				}}
				title="Occupancy height counts only time spent moving faster than this. 0 = include standing, 2 = moving-only."
			/>
			<span class="value-label">≥ {floorInput === 0 ? 'all' : `${floorInput} km/h`}</span>
		</div>
		<div class="floor-row">
			<input
				type="range"
				min="0"
				max="200"
				step="1"
				bind:value={ceilInput}
				onchange={() => {
					if (ceilInput < floorInput) floorInput = ceilInput;
					speedFloor.set(floorInput);
					speedCeil.set(ceilInput);
				}}
				title="Occupancy height counts only time spent moving slower than this. 200 = open-ended."
			/>
			<span class="value-label">≤ {ceilInput >= 200 ? 'max' : `${ceilInput} km/h`}</span>
		</div>
	</div>

	{#if $colorMode === 'brake' || $colorMode === 'accel'}
		<div class="fld">
			<span>|a| ≥</span>
			<div class="floor-row">
				<input
					type="range"
					min="0.5"
					max="10"
					step="0.5"
					bind:value={threshInput}
					onchange={() => accelThresh.set(threshInput)}
					title="Severity threshold (m/s²) for both modes. 2.5 ≈ firm, 5 ≈ hard, 8+ ≈ emergency stop."
				/>
				<span class="value-label">{threshInput} m/s²</span>
			</div>
		</div>
	{/if}

	<div class="fld">
		<span>View</span>
		<div class="btn-group">
			<button class="btn" class:active={$extruded} onclick={() => extruded.set(!$extruded)}
				>3D</button
			>
		</div>
	</div>
	<span class="fhint"
		>Every device's driving, whatever the device list holds. A click on a cell pins its card.</span
	>
</div>

<style>
	.traffic-controls {
		display: flex;
		flex-direction: column;
		gap: 10px;
		color: #ddd;
		font-size: 12px;
	}
	.fld {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.fld > span {
		font-size: 11px;
		color: #999;
	}
	.fhint {
		font-size: 12px;
		color: #aaa;
	}
	.section-label {
		font-size: 0.85em;
		color: #aaa;
	}
	.value-label {
		color: #eee;
		font-weight: 600;
	}
	.sep {
		color: #aaa;
	}
	.avg {
		color: #777;
		font-size: 0.85em;
	}
	.time-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.floor-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.floor-row input[type='range'] {
		flex: 1;
		min-width: 0;
		accent-color: #4a90e2;
		cursor: pointer;
	}
	.floor-row .value-label {
		min-width: 70px;
		font-size: 0.85em;
	}
	.play-btn {
		background: #333;
		border: 1px solid #555;
		border-radius: 4px;
		color: #ccc;
		cursor: pointer;
		font-size: 11px;
		padding: 2px 7px;
		line-height: 1.4;
		flex-shrink: 0;
	}
	.play-btn:hover {
		background: #444;
	}
	.play-btn.playing {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}
	/* The slider over its cached-bins line. */
	.slider-wrap {
		position: relative;
		height: 22px;
		display: flex;
		align-items: center;
	}
	.track-canvas {
		position: absolute;
		left: 0;
		top: 50%;
		transform: translateY(-50%);
		width: 100%;
		height: 14px;
		border-radius: 4px;
		pointer-events: none;
	}
	.track-input {
		position: relative;
		width: 100%;
		z-index: 1;
		-webkit-appearance: none;
		appearance: none;
		background: transparent;
		height: 22px;
		margin: 0;
		cursor: pointer;
	}
	.track-input::-webkit-slider-runnable-track {
		background: transparent;
		height: 14px;
	}
	.track-input::-moz-range-track {
		background: transparent;
		height: 14px;
		border: none;
	}
	.track-input::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		margin-top: -1px;
	}
	.track-input::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		border: none;
	}
	.cache-label {
		font-size: 10px;
		color: #777;
		text-align: right;
	}
	.prefetch-dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		margin-left: 6px;
		border-radius: 50%;
		background: #4a90e2;
		animation: pulse 1s ease-in-out infinite;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.25;
		}
	}
	.day-tick-row {
		display: flex;
		justify-content: space-between;
		padding: 0 2px;
	}
	.day-tick {
		font-size: 11px;
		font-weight: 600;
		color: #666;
		flex: 1;
		text-align: center;
	}
	.day-tick.active {
		color: #4a90e2;
	}
	.btn-group {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.btn {
		padding: 6px 10px;
		white-space: nowrap;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
	}
	.btn.active {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}
	.btn:hover:not(.active) {
		background: #333;
	}
</style>
