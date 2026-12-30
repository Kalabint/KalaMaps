<script lang="ts">
	import { ago, apiFetch, makeSettingsResolvers, settingGroups } from '$lib/utils/settingsPage';
	import PipelineFlow from '$lib/components/PipelineFlow.svelte';
	import type { PipelineStatus } from '$lib/utils/pipelineFlow';
	import { plainValue } from '$lib/utils/workerDetail';
	import { stamp } from '$lib/utils/dateLabels';
	import { parseSpeedMarks } from '$lib/shared/speedMarks';
	import {
		MAP_CENTRE_KEYS,
		MAP_CENTRE_DESCRIPTION,
		formatLatLon,
		parseLatLon
	} from '$lib/utils/mapCentre';

	import { onMount } from 'svelte';
	import { turboHex } from '$lib/utils/colormap';
	import {
		diskNearlyFull,
		formatBytes,
		summariseStorage,
		type SegmentKey,
		type StorageUse
	} from '$lib/utils/storageUse';
	import {
		barParts,
		parseStorageView,
		storageRows,
		STORAGE_VIEW_KEY,
		type StorageView
	} from '$lib/utils/storageView';

	export let data;

	// Admin-only storage use, fetched client-side so the page does not wait on the
	// catalog query, then re-read every STORAGE_POLL_MS while the tab is visible. Sizes
	// move slowly; the rows and freshness columns come from the pipeline feed (5 s).
	const STORAGE_POLL_MS = 60_000;
	let storage: StorageUse | null = null;
	let storageError = '';
	let storageBusy = false;
	async function loadStorage() {
		if (storageBusy || document.hidden) return;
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
	// Segment colours: four stops of the app's Turbo table (blue, teal green, yellow, orange).
	// km_pruned sits at 0.35, not 0.4: beside the yellow, 0.4 falls below the colour-blind
	// separation target (protanopia), 0.35 clears it.
	const SEGMENT_COLOURS: Record<SegmentKey, string> = {
		positions: turboHex(0.2),
		pruned: turboHex(0.35),
		h3: turboHex(0.6),
		rest: turboHex(0.7)
	};
	// A nearly full host disk: Turbo's red end, the last stop that keeps 3:1 on the page.
	const DISK_WARN_COLOUR = turboHex(0.8);
	let storageView: StorageView = 'summary';
	function setStorageView(v: StorageView) {
		storageView = v;
		localStorage.setItem(STORAGE_VIEW_KEY, v);
	}
	$: summary = storage ? summariseStorage(storage) : null;
	$: bar = summary ? barParts(summary) : [];
	$: disk = storage?.disk ?? null;
	$: diskFull = disk ? diskNearlyFull(disk) : false;
	onMount(() => {
		storageView = parseStorageView(localStorage.getItem(STORAGE_VIEW_KEY));
		if (!data.isAdmin) return;
		loadStorage();
		const id = setInterval(loadStorage, STORAGE_POLL_MS);
		document.addEventListener('visibilitychange', loadStorage);
		return () => {
			clearInterval(id);
			document.removeEventListener('visibilitychange', loadStorage);
		};
	});
	const rowsText = (n: number | null) => (n === null ? '—' : Math.round(n).toLocaleString('en-CH'));

	// Live telemetry is not server-rendered: the pipeline panel polls it and hands
	// its status up, for the worker count and the table list below.
	let status: PipelineStatus | null = null;
	$: tables = status?.tables ?? [];
	$: workers = status?.workers ?? [];
	// The Summary rows: live columns from status/tables, size and share (admins) from storage.
	$: tableRows = storageRows(tables, summary, data.isAdmin);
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

	/** A text setting; the speed marks are stored as the parser reads them. */
	async function saveText(key: string, e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const marks = key === 'webservice.speed_marks_kmh' ? parseSpeedMarks(input.value) : null;
		const value = marks ? marks.join(', ') : input.value;
		if (await api('PUT', keyPath(key), { value })) input.value = value;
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
		<span class="build" title="The KalaMaps version this container was built as"
			>KalaMaps {data.build}</span
		>
	</div>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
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

	<!-- Tables and storage. Admins always see it: size and share of the database tables
	     (/api/storage is admin-only) beside each table's live rows and freshness, and the
	     disk the database lies on. Others see only the live columns, under "Show internal names", as the
	     Tables block that this replaces showed them. -->
	<div class="blk" class:internal={!data.isAdmin} data-testid="storage-use">
		<div class="blk-head">
			<div class="lhs">
				<h4>{data.isAdmin ? 'Tables and storage' : 'Tables'}</h4>
				<span class="src"
					>status/tables{data.isAdmin ? ' · pg_class sizes · df in the data directory' : ''}</span
				>
			</div>
			{#if data.isAdmin}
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
				</span>
			{/if}
		</div>
		{#if data.isAdmin && storageError}
			<div class="notice warn" style="margin:0 0 12px">
				<span class="material-icons">error_outline</span><span>{storageError}</span>
			</div>
		{/if}
		{#if data.isAdmin && storageView === 'details'}
			{#if !storage && !storageError}
				<div class="stub">Loading…</div>
			{:else if storage}
				<p class="ch-sub" style="margin-bottom:12px">
					Database {formatBytes(storage.dbBytes)} · core tables {formatBytes(storage.coreBytes)}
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
		{:else}
			{#if data.isAdmin}
				<!-- One whole split four ways: a thin segmented bar, its figures in the table
				     below, where each row's swatch names its part. -->
				<div class="st-total">
					{#if storage && summary}
						{formatBytes(summary.totalBytes)} in database tables · {formatBytes(storage.coreBytes)}
						of it in core tables
					{:else}
						Database tables{storageError ? '' : ' …'}
					{/if}
				</div>
				<div
					class="st-bar"
					class:empty={bar.length === 0}
					role="img"
					aria-label={bar.length
						? 'Share of the database tables: ' +
							bar.map((p) => `${p.label} ${p.pct.toFixed(1)}%`).join(', ')
						: 'Share of the database tables: not read'}
					data-testid="storage-bar"
				>
					{#each bar as p (p.key)}
						<span
							style="flex:{p.width} 1 0; background:{SEGMENT_COLOURS[p.key]}"
							title="{p.label}: {formatBytes(p.bytes)}, {p.pct.toFixed(1)}%"
						></span>
					{/each}
				</div>
			{/if}
			<div class="tscroll">
				<table class="dtable st-table" data-testid="storage-summary">
					<thead>
						<tr>
							<th>Table</th>
							{#if data.isAdmin}
								<th class="num">Size</th>
								<th class="num">Share</th>
							{/if}
							<th>Freshness</th>
							<th class="num">Rows (est.)</th>
							<th>Latest fixtime</th>
						</tr>
					</thead>
					<tbody>
						{#each tableRows as r (r.key)}
							{@const t = r.live}
							<tr>
								<td>
									<div class="st-name">
										{#if data.isAdmin}
											<i class="st-swatch" style="background:{SEGMENT_COLOURS[r.key]}"></i>
										{/if}
										<div>
											<div class:mono={!r.table}>
												{r.label}{#if r.table}<span class="st-tbl">{r.table}</span>{/if}
											</div>
											{#if r.note}<div class="st-sub">{r.note}</div>{/if}
										</div>
									</div>
								</td>
								{#if data.isAdmin}
									<td class="num"
										>{r.bytes !== null ? formatBytes(r.bytes) : storageError ? '—' : '…'}</td
									>
									<td class="num">{r.pct !== null ? `${r.pct.toFixed(1)}%` : ''}</td>
								{/if}
								{#if r.liveName === null}
									<td></td><td></td><td></td>
								{:else if !loaded}
									<td class="dim">…</td><td class="num dim">…</td><td class="dim">…</td>
								{:else}
									<td class="nowrap">
										{#if t && fresh(t.latestFixtime)}
											<span class="freshpill {fresh(t.latestFixtime)}"
												>● {ago(t.latestFixtime)}</span
											>
										{:else}
											<span class="dim">—</span>
										{/if}
									</td>
									<td class="num">
										{t && t.rows !== null ? t.rows.toLocaleString('en-CH') : '—'}
									</td>
									<td class="mono nowrap" style="font-size:12px">
										{t?.latestFixtime ? stamp(new Date(t.latestFixtime)) : '—'}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
		{#if data.isAdmin && disk}
			<!-- The disk is a different whole from the shares above: its own meter. -->
			<div
				class="st-disk"
				class:full={diskFull}
				style={diskFull
					? `--st-disk:${DISK_WARN_COLOUR}; --st-disk-track:${DISK_WARN_COLOUR}2e`
					: undefined}
				data-testid="storage-disk"
			>
				<div class="st-disk-head">Database disk</div>
				<div class="st-meter" role="img" aria-label="Database disk {disk.usedPct}% used">
					<span style="width:{Math.min(100, disk.usedPct)}%"></span>
				</div>
				<div class="st-disk-line">
					{#if diskFull}
						<span class="material-icons" aria-hidden="true">warning</span>
					{/if}
					<strong>{formatBytes(disk.freeBytes)} free</strong>
					<span>
						{diskFull ? '· nearly full: ' : '· '}{formatBytes(disk.usedBytes)} used ({disk.usedPct}%)
					</span>
				</div>
			</div>
		{/if}
	</div>

	<!-- Webservice setting (admin-only editor) -->
	{#if data.isAdmin}
		{#each settingGroups(rows, 'General') as [heading, grouped] (heading)}
			<div class="blk">
				<div class="blk-head">
					<div class="lhs">
						<h4>{heading}</h4>
						<span class="src">km_settings · webservice.*</span>
					</div>
					{#if heading === 'General'}
						<span class="rhs internal"
							><span>{rows.length + (centreSchema.length ? 1 : 0)} settings · editable</span></span
						>
					{/if}
				</div>
				{#if heading === 'General' && centreSchema.length}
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
				{#each grouped as s (s.key)}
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
								<div class="num-unit">
									<input
										class="num"
										type="number"
										step="any"
										min={s.min}
										max={s.max}
										aria-label={s.label}
										data-setting={s.key}
										value={effective(s.key)}
										disabled={busy}
										on:change={(e) => saveNumber(s.key, e)}
									/>
									{#if s.unit}<span class="unit">{s.unit}</span>{/if}
								</div>
							{:else if s.type === 'string'}
								<input
									class="paramctl"
									style="width:200px"
									aria-label={s.label}
									data-setting={s.key}
									value={effective(s.key)}
									disabled={busy}
									on:change={(e) => saveText(s.key, e)}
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
									Default: {plainValue(s.default)} {s.unit ?? ''}
								{/if}
							</span>
						</div>
					</div>
				{/each}
			</div>
		{/each}
	{/if}

	<!-- Env (read-only, redacted): admin-only, so non-admins get [] and see no section -->
	{#if data.env.length}
		<div class="blk internal">
			<div class="blk-head"><div class="lhs"><h4>Environment</h4></div></div>
			<div class="src" style="font-size:11px;color:var(--km-text-muted);margin:-6px 0 12px;">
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
	{/if}
</div>

<style>
	.stub {
		padding: 16px 4px;
		color: var(--km-text-muted);
		font-size: 13px;
	}
	.build {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11.5px;
		color: var(--km-text-muted);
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
	.num-unit {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.dim {
		color: var(--km-text-muted);
	}
	.nowrap {
		white-space: nowrap;
	}
	/* Share bar: thin, rounded ends, a 2px gap of the page between parts. */
	.st-total {
		font-size: 12px;
		color: var(--km-text-muted);
		margin-bottom: 6px;
	}
	.st-bar {
		display: flex;
		gap: 2px;
		height: 8px;
		border-radius: 4px;
		overflow: hidden;
		margin-bottom: 12px;
	}
	.st-bar.empty {
		background: var(--km-surface-sunk);
	}
	.st-bar > span {
		min-width: 0;
	}
	.st-name {
		display: flex;
		align-items: flex-start;
		gap: 8px;
	}
	.st-swatch {
		flex: none;
		width: 10px;
		height: 10px;
		margin-top: 3px;
		border-radius: 2px;
	}
	.st-tbl {
		margin-left: 6px;
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.st-sub {
		font-size: 11px;
		color: var(--km-text-muted);
		margin-top: 2px;
	}
	.st-table td.num {
		white-space: nowrap;
	}
	/* Database disk meter: grey, or Turbo red with a tinted track from DISK_WARN_PCT. */
	.st-disk {
		--st-disk: var(--km-text-muted);
		--st-disk-track: var(--km-surface-sunk);
		margin-top: 18px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.st-disk-head {
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.st-meter {
		height: 8px;
		border-radius: 4px;
		background: var(--st-disk-track);
		overflow: hidden;
	}
	.st-meter > span {
		display: block;
		height: 100%;
		background: var(--st-disk);
	}
	.st-disk-line {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 6px;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.st-disk-line strong {
		font-size: 15px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.st-disk-line .material-icons {
		font-size: 18px;
		color: var(--st-disk);
	}
	/* Phone: Table, Size, Share and Freshness fit without scrolling; rows and the
	   fixtime scroll in. */
	@media (max-width: 640px) {
		.st-table th,
		.st-table td {
			padding: 8px 6px;
		}
	}
</style>
