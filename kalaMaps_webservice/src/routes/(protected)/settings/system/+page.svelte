<script lang="ts">
	import { ago, apiFetch, makeSettingsResolvers } from '$lib/utils/settingsPage';
	import PipelineFlow from '$lib/components/PipelineFlow.svelte';
	import type { PipelineStatus } from '$lib/utils/pipelineFlow';
	import { plainValue } from '$lib/utils/workerDetail';
	import {
		MAP_CENTRE_KEYS,
		MAP_CENTRE_DESCRIPTION,
		formatLatLon,
		parseLatLon
	} from '$lib/utils/mapCentre';

	import { onMount } from 'svelte';
	import { turboHex } from '$lib/utils/colormap';
	import {
		formatBytes,
		formatGB,
		summariseStorage,
		type SegmentKey,
		type StorageUse
	} from '$lib/utils/storageUse';
	import { parseStorageView, STORAGE_VIEW_KEY, type StorageView } from '$lib/utils/storageView';

	export let data;

	// Admin-only storage use, fetched client-side so the page does not wait on the
	// catalog query; the refresh button re-reads it.
	let storage: StorageUse | null = null;
	let storageError = '';
	let storageBusy = false;
	async function loadStorage() {
		storageBusy = true;
		try {
			const r = await fetch('/api/storage');
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			storage = await r.json();
			storageError = '';
		} catch (e) {
			storageError = `Could not read storage use: ${(e as Error).message}`;
		}
		storageBusy = false;
	}
	// Segment colours: four stops of the app's Turbo table (blue, green, yellow, orange).
	const SEGMENT_COLOURS: Record<SegmentKey, string> = {
		positions: turboHex(0.2),
		pruned: turboHex(0.4),
		h3: turboHex(0.6),
		rest: turboHex(0.7)
	};
	let storageView: StorageView = 'summary';
	function setStorageView(v: StorageView) {
		storageView = v;
		localStorage.setItem(STORAGE_VIEW_KEY, v);
	}
	$: summary = storage ? summariseStorage(storage) : null;
	onMount(() => {
		storageView = parseStorageView(localStorage.getItem(STORAGE_VIEW_KEY));
		if (data.isAdmin) loadStorage();
	});
	const rowsText = (n: number | null) => (n === null ? '—' : Math.round(n).toLocaleString('en-CH'));

	// Live telemetry is not server-rendered: the pipeline panel polls it and hands
	// its status up, for the worker count and the table list below.
	let status: PipelineStatus | null = null;
	$: tables = status?.tables ?? [];
	$: workers = status?.workers ?? [];
	$: loaded = status !== null;

	let errorMsg = '';
	let busy = false;

	$: ({ overrideFor, effective } = makeSettingsResolvers(data.overrides, data.schema));

	async function api(method: string, path: string, body?: unknown) {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
		return r.ok;
	}

	// The map centre is two keys shown as one point; the other keys render one row each.
	const centreKeys: string[] = Object.values(MAP_CENTRE_KEYS);
	const keyPath = (k: string) => `/api/settings/${encodeURIComponent(k)}`;
	$: rows = data.schema.filter((s: { key: string }) => !centreKeys.includes(s.key));
	$: centreSchema = data.schema.filter((s: { key: string }) => centreKeys.includes(s.key));
	$: centreOverridden = centreKeys.some((k) => !!overrideFor(k));
	// Only an administrator gets the schema; without it there is no centre to show.
	$: centreDefault = centreSchema.length
		? formatLatLon(
				centreSchema.find((s: { key: string }) => s.key === MAP_CENTRE_KEYS.lat)?.default as number,
				centreSchema.find((s: { key: string }) => s.key === MAP_CENTRE_KEYS.lon)?.default as number
			)
		: '';
	$: centreText = centreSchema.length
		? formatLatLon(
				effective(MAP_CENTRE_KEYS.lat) as number,
				effective(MAP_CENTRE_KEYS.lon) as number
			)
		: '';
	function saveNumber(key: string, e: Event) {
		const v = parseFloat((e.currentTarget as HTMLInputElement).value);
		if (!isNaN(v)) api('PUT', keyPath(key), { value: v });
	}

	async function saveCentre(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const p = parseLatLon(input.value);
		if ('error' in p) {
			errorMsg = p.error;
			return;
		}
		// Both keys or neither: if the second write fails, drop the first.
		if (!(await api('PUT', keyPath(MAP_CENTRE_KEYS.lat), { value: p.lat }))) return;
		if (!(await api('PUT', keyPath(MAP_CENTRE_KEYS.lon), { value: p.lon }))) {
			const msg = errorMsg;
			await api('DELETE', keyPath(MAP_CENTRE_KEYS.lat));
			errorMsg = msg;
		}
	}
	async function revertCentre() {
		await api('DELETE', keyPath(MAP_CENTRE_KEYS.lat));
		await api('DELETE', keyPath(MAP_CENTRE_KEYS.lon));
	}

	function fresh(iso: string | null): 'ok' | 'stale' | null {
		if (!iso) return null;
		return Date.now() - new Date(iso).getTime() < 15 * 60 * 1000 ? 'ok' : 'stale';
	}

	$: aliveCount = workers.filter((w) => w.alive).length;
	$: deadCount = workers.length - aliveCount;
</script>

<svelte:head>
	<title>KalaMaps - System</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>System</h3>
		<span class="build" title="The git commit this container was built from">{data.build}</span>
	</div>
	<p class="ch-sub">
		{#if data.isAdmin}General settings, and the state of the background workers.{:else}The state of
			the background workers.{/if}
		<span class="internal"
			>A worker is marked dead when now − last_seen exceeds 3× its tick interval.</span
		>
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<!-- Webservice setting (admin-only editor) -->
	{#if data.isAdmin}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>General</h4>
					<span class="src">km_settings · webservice.*</span>
				</div>
				<span class="rhs internal"
					><span>{rows.length + (centreSchema.length ? 1 : 0)} settings · editable</span></span
				>
			</div>
			{#if centreSchema.length}
				<div class="set-row" class:overridden={centreOverridden} data-testid="map-centre">
					<div class="set-info">
						<div class="keyline">
							<span class="kkey">Default map centre</span>
							<span class="ikey internal"
								>webservice.map_center_lat · webservice.map_center_lon</span
							>
							<span class="cbadge">webservice</span>
						</div>
						<div class="desc">
							Where the map opens for everyone without a view of their own. Paste “latitude,
							longitude” from a map app.
						</div>
						<div class="desc internal">{MAP_CENTRE_DESCRIPTION}</div>
					</div>
					<div class="set-ctl">
						<input
							class="paramctl"
							style="width:200px"
							value={centreText}
							disabled={busy}
							on:change={saveCentre}
						/>
						<span class="state">
							{#if centreOverridden}
								<span class="override">Changed</span> ·
								<button class="revert" on:click={revertCentre}>reset</button>
							{:else}
								Default: {centreDefault}
							{/if}
						</span>
					</div>
				</div>
			{/if}
			{#each rows as s (s.key)}
				{@const o = overrideFor(s.key)}
				<div class="set-row" class:overridden={!!o}>
					<div class="set-info">
						<div class="keyline">
							<span class="kkey">{s.label}</span>
							<span class="ikey internal">{s.key}</span>
							<span class="cbadge">{s.consumer}</span>
						</div>
						<div class="desc">{s.help}</div>
						<div class="desc internal">{s.description}</div>
					</div>
					<div class="set-ctl">
						{#if s.type === 'boolean'}
							<label class="toggle">
								<input
									type="checkbox"
									checked={effective(s.key) === true}
									disabled={busy}
									on:change={(e) =>
										api('PUT', `/api/settings/${encodeURIComponent(s.key)}`, {
											value: e.currentTarget.checked
										})}
								/>
								<span class="track"></span><span class="thumb"></span>
							</label>
						{:else if s.type === 'number'}
							<input
								class="num"
								type="number"
								step="any"
								min={s.min}
								max={s.max}
								value={effective(s.key)}
								disabled={busy}
								on:change={(e) => saveNumber(s.key, e)}
							/>
						{/if}
						<span class="state">
							{#if o}
								<span class="override">Changed</span> ·
								<button
									class="revert"
									on:click={() => api('DELETE', `/api/settings/${encodeURIComponent(s.key)}`)}
								>
									reset
								</button>
							{:else}
								Default: {plainValue(s.default)}
							{/if}
						</span>
					</div>
				</div>
			{/each}
		</div>
	{/if}

	<!-- Workers -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Pipeline</h4>
				<span class="src">km_workers · liveness</span>
			</div>
			<span class="rhs">{aliveCount} running · {deadCount} stopped</span>
		</div>
		<PipelineFlow bind:status links={data.isAdmin} />
	</div>

	<!-- Tables -->
	<div class="blk internal">
		<div class="blk-head">
			<div class="lhs">
				<h4>Tables</h4>
				<span class="src">status/tables · row counts &amp; freshness</span>
			</div>
		</div>
		<div class="tscroll">
			<table class="dtable">
				<thead>
					<tr
						><th>Table</th><th class="num">Rows (est.)</th><th>Latest fixtime</th><th
							style="width:140px">Freshness</th
						></tr
					>
				</thead>
				<tbody>
					{#if !loaded}
						<tr><td colspan="4" class="stub">Loading…</td></tr>
					{/if}
					{#each tables as t (t.name)}
						<tr>
							<td class="mono">{t.name}</td>
							<td class="num">{t.rows === null ? '—' : t.rows.toLocaleString('en-CH')}</td>
							<td class="mono" style="font-size:12px">
								{t.latestFixtime ? new Date(t.latestFixtime).toLocaleString() : '—'}
							</td>
							<td>
								{#if fresh(t.latestFixtime)}
									<span class="freshpill {fresh(t.latestFixtime)}">● {ago(t.latestFixtime)}</span>
								{:else}
									<span style="color:var(--km-text-dim)">—</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>

	<!-- Storage (admin-only) -->
	{#if data.isAdmin}
		<div class="blk" data-testid="storage-use">
			<div class="blk-head">
				<div class="lhs">
					<h4>Storage</h4>
					<span class="src">pg_class · sizes, rows are planner estimates</span>
				</div>
				<span class="rhs st-ctl">
					<div class="seg" role="tablist" aria-label="Storage view">
						{#each ['summary', 'details'] as v (v)}
							<button
								role="tab"
								aria-selected={storageView === v}
								class:on={storageView === v}
								data-testid="storage-view-{v}"
								on:click={() => setStorageView(v as StorageView)}
							>
								{v === 'summary' ? 'Summary' : 'Details'}
							</button>
						{/each}
					</div>
					<button class="revert" disabled={storageBusy} on:click={loadStorage}>refresh</button>
				</span>
			</div>
			{#if storageError}
				<div class="notice warn">
					<span class="material-icons">error_outline</span><span>{storageError}</span>
				</div>
			{:else if !storage}
				<div class="stub">Loading…</div>
			{:else if storageView === 'summary' && summary}
				<div class="tscroll">
					<table class="dtable" data-testid="storage-summary">
						<thead>
							<tr
								><th>Part</th><th class="num">Size</th><th style="width:40%">Share of database</th
								></tr
							>
						</thead>
						<tbody>
							{#each summary.segments as s (s.key)}
								<tr>
									<td class="mono">{s.label}</td>
									<td class="num">{formatGB(s.bytes)}</td>
									<td>
										<span class="st-share">
											<span class="st-track"
												><span
													class="st-fill"
													style="width:{s.pct}%; background:{SEGMENT_COLOURS[s.key]}"
												></span></span
											>
											<span class="st-pct">{s.pct.toFixed(1)}%</span>
										</span>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="st-note" style="margin-top:10px" data-testid="storage-rest">
					rest: {formatGB(summary.restCoreBytes)} core, {formatGB(summary.restOtherBytes)} other tables
				</p>
				{#if storage.disk}
					<div class="st-disk" data-testid="storage-disk">
						<div class="st-diskbar">
							<div style="width:{storage.disk.usedPct}%"></div>
						</div>
						<span class="st-note">
							Host disk: used {formatGB(storage.disk.usedBytes)} ({storage.disk.usedPct}%) · free
							{formatGB(storage.disk.freeBytes)}
						</span>
					</div>
				{/if}
			{:else}
				<p class="ch-sub" style="margin-bottom:12px">
					Database {formatBytes(storage.dbBytes)} · core tables {formatBytes(storage.coreBytes)}
					{#if storage.disk}
						<br />Host disk (as seen by the webservice container): {formatBytes(
							storage.disk.sizeBytes
						)} · used {formatBytes(storage.disk.usedBytes)} ({storage.disk.usedPct}%) · free {formatBytes(
							storage.disk.freeBytes
						)}
					{/if}
				</p>
				<div class="tscroll">
					<table class="dtable">
						<thead>
							<tr
								><th>Core table</th><th class="num">Total</th><th class="num">Table</th><th
									class="num">Indexes</th
								><th class="num">Rows (est.)</th></tr
							>
						</thead>
						<tbody>
							{#each storage.core as t (t.name)}
								<tr>
									<td class="mono">{t.name}</td>
									<td class="num">{formatBytes(t.totalBytes)}</td>
									<td class="num">{formatBytes(t.tableBytes)}</td>
									<td class="num">{formatBytes(t.indexBytes)}</td>
									<td class="num">{rowsText(t.rowsEst)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				{#if storage.other.length}
					<details style="margin-top:12px">
						<summary>
							Other tables: {storage.other.length} · {formatBytes(storage.otherBytes)}
						</summary>
						<div class="tscroll">
							<table class="dtable">
								<thead>
									<tr
										><th>Table</th><th class="num">Total</th><th class="num">Table</th><th
											class="num">Indexes</th
										><th class="num">Rows (est.)</th></tr
									>
								</thead>
								<tbody>
									{#each storage.other as t (t.name)}
										<tr>
											<td class="mono">{t.name}</td>
											<td class="num">{formatBytes(t.totalBytes)}</td>
											<td class="num">{formatBytes(t.tableBytes)}</td>
											<td class="num">{formatBytes(t.indexBytes)}</td>
											<td class="num">{rowsText(t.rowsEst)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					</details>
				{/if}
			{/if}
		</div>
	{/if}

	<!-- Env (read-only, redacted) -->
	<div class="blk internal">
		<div class="blk-head"><div class="lhs"><h4>Environment</h4></div></div>
		<div class="src" style="font-size:11px;color:var(--km-text-dim);margin:-6px 0 12px;">
			status/config · class 1 · read-only
		</div>
		<div class="tscroll">
			<table class="dtable">
				<thead><tr><th>Key</th><th>Value</th></tr></thead>
				<tbody>
					{#each data.env as e (e.key)}
						<tr>
							<td class="mono" style="font-size:12px">{e.key}</td>
							<td><span class="envval" class:masked={e.redacted}>{e.value}</span></td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>

	<div class="notice internal">
		<span class="material-icons">shield</span>
		<span>
			Restart-bound knobs show here read-only — they belong to the <code>.env</code> class and
			cannot graduate to editable <code>km_settings</code>. Keys matching SECRET / PASSWORD are
			masked server-side.
		</span>
	</div>
</div>

<style>
	.stub {
		padding: 16px 4px;
		color: var(--km-text-dim);
		font-size: 13px;
	}
	.build {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11.5px;
		color: var(--km-text-dim);
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border);
		padding: 2px 8px;
		border-radius: 10px;
	}
	.st-ctl {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	.st-share {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.st-track {
		flex: 1;
		height: 10px;
		border-radius: 5px;
		background: var(--km-surface-sunk);
		overflow: hidden;
	}
	.st-fill {
		display: block;
		height: 100%;
	}
	.st-pct {
		min-width: 48px;
		text-align: right;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-dim);
	}
	.st-note {
		font-size: 12px;
		color: var(--km-text-dim);
		margin: 0;
	}
	.st-disk {
		margin-top: 14px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.st-diskbar {
		height: 6px;
		border-radius: 3px;
		background: var(--km-surface-sunk);
		overflow: hidden;
	}
	.st-diskbar > div {
		height: 100%;
		background: var(--km-text-dim);
	}
</style>
