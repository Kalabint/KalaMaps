<script lang="ts">
	import { DateInput } from 'date-picker-svelte';
	import type { SimStatus, SimMode } from '$lib/server/simEngine';
	import { deviceRefKey } from '$lib/deviceRef';

	// (serverId, id) is the identity: device ids repeat across servers.
	interface Device {
		serverId: string;
		id: number;
		name: string;
	}

	let {
		devices = [],
		serverNames = {},
		simTables = ['tc_positions'],
		status = null,
		onstart,
		onstop,
		onscrub,
		onrate
	}: {
		devices: Device[];
		serverNames?: Record<string, string>;
		simTables: string[];
		status: SimStatus | null;
		onstart: (opts: {
			deviceKeys: string[];
			startServertime: Date;
			table: string;
			mode: SimMode;
			rowsPerSec: number;
			loop: boolean;
		}) => void;
		onstop: () => void;
		onscrub: (deltaMs: number) => void;
		onrate: (rowsPerSec: number) => void;
	} = $props();

	// ── Config ─────────────────────────────────────────────────────────────
	const TODAY = new Date();
	let startVal = $state<Date>(
		new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate(), 0, 0, 0)
	);
	let selectedTable = $state<string>('tc_positions');
	let mode = $state<SimMode>('time');
	let rowsPerSec = $state<number>(5);
	let loop = $state<boolean>(true);

	// Picked devices as deviceRefKey strings ("serverId:deviceId").
	const keyOf = (d: Device) => deviceRefKey({ serverId: d.serverId, deviceId: d.id });
	let picked = $state<string[]>([]);
	const byServer = $derived.by(() => {
		const m = new Map<string, Device[]>();
		for (const d of devices) m.set(d.serverId, [...(m.get(d.serverId) ?? []), d]);
		return [...m];
	});
	// The engine reports bare ids (its source is one Traccar's table), so an id
	// shared by several servers names every authorised device that carries it.
	const replaying = $derived(
		(status?.deviceIds ?? [])
			.map((id) => {
				const names = devices.filter((d) => d.id === id).map((d) => d.name);
				return names.length ? `${names.join(' / ')} (${id})` : String(id);
			})
			.join(', ')
	);

	const PRESETS = [
		{ label: 'Midday', iso: '2026-01-01T12:00:00Z' },
		{ label: 'Morning', iso: '2026-01-01T06:00:00Z' }
	] as const;

	function applyPreset(iso: string) {
		startVal = new Date(iso);
	}

	function tableLabel(t: string): string {
		if (t === 'tc_positions') return 'Raw (tc_positions)';
		const m = t.match(/kalaMaps_(\d+[a-z])_(\d+[a-z])/);
		return m ? `${m[1]} / ${m[2]}` : t;
	}

	// ── Scrub units (split-container style) ────────────────────────────────
	const SCRUB_UNITS = [
		{ label: 'Minute', ms: 60_000 },
		{ label: 'Hour', ms: 3_600_000 },
		{ label: 'Day', ms: 86_400_000 },
		{ label: 'Week', ms: 7 * 86_400_000 },
		{ label: 'Month', ms: 30 * 86_400_000 },
		{ label: 'Year', ms: 365 * 86_400_000 }
	] as const;

	function formatSimTime(iso: string | null): string {
		if (!iso) return '—';
		return new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
	}

	const running = $derived(status?.running ?? false);
</script>

<div class="side-panel sim-panel bg-[#2a2a2a] text-white border border-neutral-600 shadow-sm">
	<h3 class="text-lg font-semibold text-white text-center py-2 border-b border-neutral-600">
		Live Sim
		<span class="device-badge">{picked.length} of {devices.length} devices</span>
	</h3>

	<!-- Status (always visible) -->
	<div class="px-4 py-2 flex items-center gap-2 border-b border-neutral-600">
		<span class="status-dot" class:running></span>
		<span class="text-sm {running ? 'text-white' : 'text-neutral-400'}">
			{running ? 'Running' : 'Stopped'}
		</span>
		{#if running}
			<span class="text-sm text-white ml-auto tabular-nums">
				{formatSimTime(status?.currentServertime ?? null)}
			</span>
		{/if}
	</div>
	{#if running}
		<div class="px-4 py-1 text-xs text-neutral-300 border-b border-neutral-600">
			Replaying: {replaying}
		</div>
	{/if}

	<!-- Config (always visible) -->
	<div class="panel-section border-t border-neutral-600 px-4 py-2">
		<h4 class="text-sm font-semibold text-center text-white mb-2">Presets</h4>
		<div class="panel-controls flex flex-wrap gap-2">
			{#each PRESETS as p (p.iso)}
				<button class="btn-panel flex-1" onclick={() => applyPreset(p.iso)}>{p.label}</button>
			{/each}
		</div>
	</div>

	<div class="panel-section border-t border-neutral-600 px-4 py-2">
		<label class="flex items-center justify-between gap-2 text-sm mb-3">
			Start:
			<DateInput
				bind:value={startVal}
				format="yyyy-MM-dd HH:mm"
				min={new Date(2010, 0, 1)}
				max={new Date()}
				timePrecision="minute"
				dynamicPositioning={true}
			/>
		</label>

		<span class="text-xs text-neutral-400 uppercase tracking-wide block mb-1">Devices</span>
		<div class="device-pick mb-3">
			{#each byServer as [serverId, list] (serverId)}
				<div class="text-xs text-neutral-400 mt-1">{serverNames[serverId] ?? serverId}</div>
				{#each list as d (keyOf(d))}
					<label class="flex items-center gap-2 text-sm cursor-pointer">
						<input
							type="checkbox"
							value={keyOf(d)}
							bind:group={picked}
							style="accent-color:#5090ff"
						/>
						{d.name} <span class="text-neutral-500">({d.id})</span>
					</label>
				{/each}
			{/each}
		</div>

		<span class="text-xs text-neutral-400 uppercase tracking-wide block mb-1">Table</span>
		<select class="sim-select w-full mb-3" bind:value={selectedTable}>
			{#each simTables as t (t)}
				<option value={t}>{tableLabel(t)}</option>
			{/each}
		</select>

		<span class="text-xs text-neutral-400 uppercase tracking-wide block mb-1">Mode</span>
		<div class="flex gap-1 mb-2">
			<button
				class="btn-panel flex-1 {mode === 'time' ? 'bg-white/20' : ''}"
				onclick={() => (mode = 'time')}>Time</button
			>
			<button
				class="btn-panel flex-1 {mode === 'row' ? 'bg-white/20' : ''}"
				onclick={() => (mode = 'row')}>Row</button
			>
		</div>

		{#if mode === 'row'}
			<div class="mb-2">
				<span class="text-xs text-neutral-400">
					Rate: <strong class="text-white">{rowsPerSec.toFixed(1)}</strong> rows/s
					{#if running}<span class="text-green-400"> · live</span>{/if}
				</span>
				<input
					type="range"
					min="0.5"
					max="50"
					step="0.5"
					bind:value={rowsPerSec}
					oninput={() => {
						if (running) onrate(rowsPerSec);
					}}
					class="w-full mt-1"
					style="accent-color:#5090ff"
				/>
			</div>
		{/if}

		<label class="flex items-center gap-2 text-sm text-neutral-400 cursor-pointer mb-3">
			<input type="checkbox" bind:checked={loop} style="accent-color:#5090ff" />
			Loop (restart when data ends)
		</label>

		<button
			class="btn-panel w-full {running
				? 'border-blue-500/50 text-blue-300 hover:bg-blue-900/30'
				: 'border-green-600/50 text-green-400 hover:bg-green-900/30'}"
			disabled={picked.length === 0}
			onclick={() =>
				onstart({
					deviceKeys: picked,
					startServertime: startVal,
					table: selectedTable,
					mode,
					rowsPerSec,
					loop
				})}
		>
			{running ? '↻ Restart with these settings' : '▶ Start'}
		</button>
	</div>

	<!-- Scrub (only while running) -->
	{#if running}
		<div class="panel-section border-t border-neutral-600 px-4 py-2">
			<h4 class="text-sm font-semibold text-center text-white mb-3">Scrub</h4>
			<div class="grid grid-cols-3 gap-2 w-full">
				{#each SCRUB_UNITS as u (u.label)}
					<div class="split-container relative group w-full">
						<button
							class="split-button left"
							onclick={() => onscrub(-u.ms)}
							aria-label="Back {u.label}">←</button
						>
						<button
							class="split-button right"
							onclick={() => onscrub(u.ms)}
							aria-label="Forward {u.label}">→</button
						>
						<span class="split-text">{u.label}</span>
					</div>
				{/each}
			</div>
			<div class="text-xs text-gray-400 text-center mt-2">Tap ← / → to scrub time</div>
		</div>

		<div class="px-4 py-2">
			<button
				class="btn-panel w-full border-red-600/50 text-red-400 hover:bg-red-900/30"
				onclick={onstop}>■ Stop</button
			>
		</div>
	{/if}
</div>

<style>
	.side-panel {
		position: absolute;
		border-radius: 4px;
		padding: 0;
		box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
		z-index: 10;
		display: flex;
		flex-direction: column;
		font-size: 14px;
		max-height: calc(100vh - 40px);
		max-height: calc(100dvh - 40px);
		overflow-y: auto;
	}

	.sim-panel {
		top: 10px;
		right: 0;
		width: 300px;
		background: #2a2a2a;
	}

	.device-pick {
		max-height: 220px;
		overflow-y: auto;
	}

	.device-badge {
		display: inline-block;
		font-size: 11px;
		font-weight: 400;
		background: rgba(255, 255, 255, 0.1);
		border-radius: 10px;
		padding: 1px 7px;
		margin-left: 8px;
		vertical-align: middle;
		color: #ccc;
	}

	/* Status dot */
	.status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		flex-shrink: 0;
		background: #555;
	}
	.status-dot.running {
		background: #40d080;
		box-shadow: 0 0 6px #40d080;
		animation: pulse 2s infinite;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.4;
		}
	}

	/* Table select */
	.sim-select {
		background: rgba(255, 255, 255, 0.07);
		border: 1px solid rgba(255, 255, 255, 0.15);
		border-radius: 4px;
		color: #e0e0e0;
		padding: 5px 8px;
		font-size: 12px;
	}

	/* Section */
	.panel-section {
		padding-top: 8px;
		margin-bottom: 4px;
	}

	/* Shared panel controls */
	.panel-controls {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-bottom: 4px;
	}

	/* Button matching DatePanel */
	/* Plain CSS, as in DatePanel: Tailwind v4 does not resolve @apply in component styles. */
	.btn-panel {
		padding: 4px 8px;
		font-size: 12px;
		line-height: 16px;
		font-weight: 500;
		color: #fff;
		border: 1px solid #737373;
		border-radius: 4px;
	}
	.btn-panel:hover {
		background-color: #404040;
	}
	.btn-panel:disabled {
		opacity: 0.5;
	}

	/* Split-container (mirror of DatePanel) */
	.split-container {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		min-height: 44px;
		background: rgba(255, 255, 255, 0.08);
		border: 1px solid rgba(255, 255, 255, 0.2);
		border-radius: 6px;
		overflow: hidden;
		transition: all 0.2s ease;
		padding: 0 2px;
	}
	.split-container:hover {
		background: rgba(255, 255, 255, 0.15);
		transform: translateY(-1px);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
	}
	.split-container:active {
		transform: translateY(0);
	}

	.split-button {
		background: none;
		border: none;
		padding: 0;
		margin: 0;
		font: inherit;
		color: rgba(255, 255, 255, 0.7);
		cursor: pointer;
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		font-weight: 500;
		font-size: 0.9rem;
		transition: all 0.2s ease;
	}
	.split-button.left {
		clip-path: polygon(0 0, 50% 0, 50% 100%, 0 100%);
	}
	.split-button.right {
		clip-path: polygon(50% 0, 100% 0, 100% 100%, 50% 100%);
	}
	.split-button.left:hover {
		background: linear-gradient(90deg, rgba(59, 130, 246, 0.2) 0%, transparent 50%);
	}
	.split-button.right:hover {
		background: linear-gradient(90deg, transparent 50%, rgba(59, 130, 246, 0.2) 100%);
	}
	.split-button:focus {
		outline: none;
	}

	.split-text {
		position: relative;
		z-index: 1;
		pointer-events: none;
		padding: 0 12px;
		font-size: 0.85rem;
		font-weight: 500;
	}

	/* DateInput dark styling */
	:global(.date-time-field) {
		background-color: #1f2937;
		color: #f9fafb;
		border-color: #374151;
	}
</style>
