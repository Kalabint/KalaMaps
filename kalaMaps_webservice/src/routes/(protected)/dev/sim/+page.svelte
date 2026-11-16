<!-- Dev Simulation control panel — no map, just sim controls -->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import SimControls from '$lib/components/map/SimControls.svelte';
	import type { SimStatus } from '$lib/server/simEngine';

	interface PageData {
		devices: { serverId: string; id: number; name: string }[];
		serverNames: Record<string, string>;
		simTables: string[];
		initialStatus: SimStatus;
	}
	let { data }: { data: PageData } = $props();

	// ── Sim status (polled every second) ─────────────────────────────────────
	let status = $state<SimStatus>(untrack(() => data.initialStatus));
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	async function pollStatus() {
		try {
			const r = await fetch('/api/dev/sim/control', { credentials: 'include' });
			if (r.ok) status = await r.json();
		} catch {
			/* network hiccup */
		}
	}

	if (browser) {
		pollStatus();
		pollTimer = setInterval(pollStatus, 1000);
	}

	// ── Sim control API calls ─────────────────────────────────────────────────
	async function postSim(body: object, deviceIds?: string) {
		// device_ids (serverId:deviceId CSV) narrows the start to the picked devices.
		const q = deviceIds ? `?device_ids=${encodeURIComponent(deviceIds)}` : '';
		const r = await fetch(`/api/dev/sim/control${q}`, {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		if (r.ok) status = await r.json();
	}

	function handleStart(opts: {
		deviceKeys: string[];
		startServertime: Date;
		table: string;
		mode: 'time' | 'row';
		rowsPerSec: number;
		loop: boolean;
	}) {
		postSim(
			{
				action: 'start',
				startServertime: opts.startServertime.toISOString(),
				table: opts.table,
				mode: opts.mode,
				rowsPerSec: opts.rowsPerSec,
				loop: opts.loop
			},
			opts.deviceKeys.join(',')
		);
	}
	const handleStop = () => postSim({ action: 'stop' });
	const handleScrub = (deltaMs: number) => postSim({ action: 'scrub', deltaMs });
	const handleRate = (rowsPerSec: number) => postSim({ action: 'rate', rowsPerSec });

	onDestroy(() => {
		if (pollTimer) clearInterval(pollTimer);
	});
</script>

<div class="page">
	<div class="page-header">
		<span class="page-title">Dev — Live Sim</span>
		<span class="subtitle">Injects historical positions into the WS stream</span>
	</div>

	<SimControls
		devices={data.devices}
		serverNames={data.serverNames}
		simTables={data.simTables}
		{status}
		onstart={handleStart}
		onstop={handleStop}
		onscrub={handleScrub}
		onrate={handleRate}
	/>
</div>

<style>
	.page {
		min-height: 100vh;
		min-height: 100dvh;
		background: #1a1a24;
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 40px 20px;
		gap: 20px;
		color: #e0e0e0;
	}

	.page-header {
		text-align: center;
	}

	.page-title {
		display: block;
		font-size: 18px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: #ccc;
		text-transform: uppercase;
	}

	.subtitle {
		display: block;
		font-size: 12px;
		color: #555;
		margin-top: 4px;
	}
</style>
