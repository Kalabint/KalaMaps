<script lang="ts">
	import { DateInput } from 'date-picker-svelte';
	import type { SimStatus, SimMode } from '$lib/server/simEngine';

	interface Device { id: number; name: string; }

	let {
		devices = [],
		simTables = ['tc_positions'],
		status = null,
		onstart,
		onstop,
		onscrub
	}: {
		devices: Device[];
		simTables: string[];
		status: SimStatus | null;
		onstart: (opts: { startServertime: Date; table: string; mode: SimMode; rowsPerSec: number; loop: boolean }) => void;
		onstop: () => void;
		onscrub: (deltaMs: number) => void;
	} = $props();

	// ── Config ─────────────────────────────────────────────────────────────
	const TODAY = new Date();
	let startVal = $state<Date>(new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate(), 0, 0, 0));
	let selectedTable = $state<string>('tc_positions');
	let mode = $state<SimMode>('time');
	let rowsPerSec = $state<number>(5);
	let loop = $state<boolean>(true);

	// Preset windows: { label, iso (UTC), table }
	const PRESETS = [
		{ label: 'Midday',     iso: '2026-01-01T12:00:00Z' },
		{ label: 'Morning',     iso: '2026-01-01T06:00:00Z' }
	] as const;

	function applyPreset(iso: string) {
		startVal = new Date(iso);
	}

	// Table display labels
	function tableLabel(t: string): string {
		if (t === 'tc_positions') return 'Raw (tc_positions)';
		const m = t.match(/kalaMaps_(\d+[a-z])_(\d+[a-z])/);
		return m ? `${m[1]} / ${m[2]}` : t;
	}

	function timeColNote(t: string): string {
		return t === 'tc_positions' ? 'servertime' : 'fixtime';
	}

	// ── Scrub helpers ──────────────────────────────────────────────────────
	const SCRUB_STEPS: { label: string; ms: number }[] = [
		{ label: '−1 y',  ms: -365 * 86_400_000 },
		{ label: '−1 mo', ms:  -30 * 86_400_000 },
		{ label: '−1 w',  ms:   -7 * 86_400_000 },
		{ label: '−1 d',  ms:       -86_400_000  },
		{ label: '−1 h',  ms:        -3_600_000  },
		{ label: '−10 m', ms:          -600_000  },
		{ label: '−1 m',  ms:           -60_000  },
		{ label: '+1 m',  ms:            60_000  },
		{ label: '+10 m', ms:           600_000  },
		{ label: '+1 h',  ms:         3_600_000  },
		{ label: '+1 d',  ms:        86_400_000  },
		{ label: '+1 w',  ms:    7 * 86_400_000  },
		{ label: '+1 mo', ms:   30 * 86_400_000  },
		{ label: '+1 y',  ms:  365 * 86_400_000  }
	];

	function formatSimTime(iso: string | null): string {
		if (!iso) return '—';
		const d = new Date(iso);
		return d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
	}

	const running = $derived(status?.running ?? false);
</script>

<div class="sim-controls">
	<div class="sim-header">
		<span class="sim-title">DEV SIM</span>
		<span class="device-badge">{devices.length} devices</span>
	</div>

	<!-- Config (hidden while running) -->
	{#if !running}
		<div class="config-section">
			<label class="field-label">Presets</label>
			<div class="preset-row">
				{#each PRESETS as p}
					<button class="preset-btn" onclick={() => applyPreset(p.iso)}>{p.label}</button>
				{/each}
			</div>

			<label class="field-label">Start time (UTC)</label>
			<DateInput
				bind:value={startVal}
				format="yyyy-MM-dd HH:mm"
				min={new Date(2010, 0, 1)}
				max={new Date()}
				timePrecision="minute"
			/>

			<label class="field-label" style="margin-top: 10px;">Source table</label>
			<select class="sim-select" bind:value={selectedTable}>
				{#each simTables as t}
					<option value={t}>{tableLabel(t)}</option>
				{/each}
			</select>

			<div class="mode-row">
				<label class="field-label">Mode</label>
				<div class="mode-toggle">
					<button
						class="mode-btn"
						class:active={mode === 'time'}
						onclick={() => (mode = 'time')}
					>Time-based</button>
					<button
						class="mode-btn"
						class:active={mode === 'row'}
						onclick={() => (mode = 'row')}
					>Row-based</button>
				</div>
			</div>

			{#if mode === 'row'}
				<div class="rate-row">
					<label class="field-label">
						Rate: <strong>{rowsPerSec.toFixed(1)}</strong> rows/s
					</label>
					<input
						type="range" min="0.5" max="50" step="0.5"
						bind:value={rowsPerSec}
						class="rate-slider"
					/>
				</div>
			{/if}

			<label class="loop-row">
				<input type="checkbox" bind:checked={loop} class="loop-check" />
				<span>Loop (restart when data ends)</span>
			</label>

			<button
				class="start-btn"
				onclick={() => onstart({ startServertime: startVal, table: selectedTable, mode, rowsPerSec, loop })}
			>
				▶ Start Simulation
			</button>
		</div>
	{/if}

	<!-- Status (always shown) -->
	<div class="status-row" class:running>
		{#if running}
			<span class="status-dot running"></span>
			<span class="status-text">
				RUNNING · {formatSimTime(status?.currentServertime ?? null)}
			</span>
		{:else}
			<span class="status-dot stopped"></span>
			<span class="status-text">STOPPED</span>
		{/if}
	</div>

	{#if running}
		<div class="running-meta">
			<span>{status?.table ?? ''} · {timeColNote(status?.table ?? '')}</span>
			{#if status?.mode === 'row'}
				<span> · {status.rowsPerSec} rows/s</span>
			{/if}
			{#if status?.loop}
				<span> · ∞ loop</span>
			{/if}
		</div>

		<!-- Scrub controls -->
		<div class="scrub-section">
			<div class="jump-buttons">
				{#each SCRUB_STEPS as step}
					<button class="jump-btn" onclick={() => onscrub(step.ms)}>{step.label}</button>
				{/each}
			</div>

			</div>

		<button class="stop-btn" onclick={onstop}>■ Stop</button>
	{/if}
</div>

<style>
	.sim-controls {
		background: rgba(20, 20, 30, 0.92);
		border: 1px solid rgba(255,255,255,0.12);
		border-radius: 8px;
		padding: 14px 16px;
		color: #e0e0e0;
		font-size: 13px;
		min-width: 280px;
		max-width: 340px;
		backdrop-filter: blur(6px);
	}

	.sim-header {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 12px;
	}

	.sim-title {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.12em;
		color: #aaa;
		text-transform: uppercase;
	}

	.device-badge {
		font-size: 11px;
		background: rgba(255,255,255,0.1);
		border-radius: 10px;
		padding: 2px 8px;
		color: #ccc;
	}

	.config-section {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-bottom: 12px;
	}

	.field-label {
		font-size: 11px;
		color: #999;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		margin-top: 8px;
		margin-bottom: 2px;
	}

	.sim-select {
		background: rgba(255,255,255,0.07);
		border: 1px solid rgba(255,255,255,0.15);
		border-radius: 4px;
		color: #e0e0e0;
		padding: 5px 8px;
		font-size: 12px;
		width: 100%;
	}

	.preset-row {
		display: flex;
		gap: 4px;
		flex-wrap: wrap;
	}

	.preset-btn {
		flex: 1;
		min-width: 0;
		padding: 4px 6px;
		background: rgba(255,255,255,0.06);
		border: 1px solid rgba(255,255,255,0.12);
		border-radius: 4px;
		color: #aaa;
		font-size: 11px;
		cursor: pointer;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition: background 0.1s;
	}

	.preset-btn:hover {
		background: rgba(255,255,255,0.13);
		color: #ddd;
	}

	.loop-row {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		color: #999;
		margin-top: 6px;
		cursor: pointer;
		user-select: none;
	}

	.loop-check {
		accent-color: #5090ff;
		width: 13px;
		height: 13px;
		cursor: pointer;
	}

	.mode-row, .rate-row {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.mode-toggle {
		display: flex;
		gap: 6px;
	}

	.mode-btn {
		flex: 1;
		padding: 5px 0;
		background: rgba(255,255,255,0.06);
		border: 1px solid rgba(255,255,255,0.12);
		border-radius: 4px;
		color: #bbb;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.15s;
	}

	.mode-btn.active {
		background: rgba(80, 160, 255, 0.25);
		border-color: rgba(80, 160, 255, 0.5);
		color: #8cc8ff;
	}

	.rate-slider {
		width: 100%;
		accent-color: #5090ff;
	}

	.start-btn {
		margin-top: 12px;
		width: 100%;
		padding: 8px 0;
		background: rgba(40, 180, 100, 0.25);
		border: 1px solid rgba(40, 180, 100, 0.5);
		border-radius: 5px;
		color: #6ee09a;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.15s;
	}

	.start-btn:hover {
		background: rgba(40, 180, 100, 0.38);
	}

	.stop-btn {
		margin-top: 10px;
		width: 100%;
		padding: 7px 0;
		background: rgba(220, 60, 60, 0.2);
		border: 1px solid rgba(220, 60, 60, 0.4);
		border-radius: 5px;
		color: #f08080;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.15s;
	}

	.stop-btn:hover {
		background: rgba(220, 60, 60, 0.35);
	}

	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border-radius: 4px;
		background: rgba(255,255,255,0.04);
		margin-bottom: 2px;
	}

	.status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.status-dot.running {
		background: #40d080;
		box-shadow: 0 0 6px #40d080;
		animation: pulse 2s infinite;
	}

	.status-dot.stopped {
		background: #666;
	}

	@keyframes pulse {
		0%, 100% { opacity: 1; }
		50% { opacity: 0.4; }
	}

	.status-text {
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		flex: 1;
	}

	.running-meta {
		font-size: 11px;
		color: #888;
		padding: 2px 8px 8px;
	}

	.scrub-section {
		margin-top: 8px;
	}

	.jump-buttons {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		gap: 3px;
		margin-bottom: 8px;
	}

	.jump-btn {
		padding: 4px 0;
		background: rgba(255,255,255,0.07);
		border: 1px solid rgba(255,255,255,0.12);
		border-radius: 4px;
		color: #ccc;
		font-size: 10px;
		cursor: pointer;
		transition: background 0.1s;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.jump-btn:hover {
		background: rgba(255,255,255,0.14);
	}

</style>
