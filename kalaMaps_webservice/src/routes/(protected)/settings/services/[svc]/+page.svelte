<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { ago, apiFetch, makeSettingsResolvers } from '$lib/utils/settingsPage';
	import { onMount } from 'svelte';
	import WorkerCard from '$lib/components/WorkerCard.svelte';

	export let data;

	// Live status (worker heartbeat + output-table freshness) is LAZY-loaded client-side
	// from the lightweight /api/status feeds — NOT the page load, whose km_h3_stats /
	// big-table scans would otherwise block the whole page. Poll while open; mirrors the
	// System page. (invalidateAll() is still used after a settings edit — see api().)
	interface WorkerInfo {
		name: string;
		version: string;
		ageS: number;
		alive: boolean;
		health?: 'fresh' | 'behind' | 'stale';
		detail: Record<string, unknown>;
	}
	interface OutputTable {
		name: string;
		rows: number | null;
		latestFixtime: string | null;
	}
	let worker: WorkerInfo | null = null;
	let outputTable: OutputTable | null = null;
	let statusLoaded = false;

	async function refreshStatus() {
		try {
			const [w, t] = await Promise.all([
				fetch('/api/status/workers').then((r) => r.json()),
				data.outputTableName
					? fetch('/api/status/tables').then((r) => r.json())
					: Promise.resolve({ tables: [] })
			]);
			worker =
				(w.workers ?? []).find(
					(x: WorkerInfo) => x.name === data.svc || x.name.startsWith(data.svc + '-')
				) ?? null;
			outputTable = data.outputTableName
				? ((t.tables ?? []).find((x: OutputTable) => x.name === data.outputTableName) ?? null)
				: null;
		} catch {
			/* keep the last-known status on a transient fetch error */
		} finally {
			statusLoaded = true;
		}
	}

	onMount(() => {
		const id = setInterval(refreshStatus, 5000);
		return () => clearInterval(id);
	});

	// The [svc] route reuses this component across navigation (onMount does not re-run when
	// switching services), so reset + refetch the status on every navigation. afterNavigate
	// fires on first mount and on each svc switch, so it covers the initial load too.
	afterNavigate(() => {
		worker = null;
		outputTable = null;
		statusLoaded = false;
		refreshStatus();
	});

	let errorMsg = '';
	let busy = false;

	// ---- settings editing (staged locally, saved per key) ----
	$: ({ overrideFor, effective } = makeSettingsResolvers(data.overrides, data.schema));

	async function api(method: string, path: string, body?: unknown): Promise<boolean> {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
		return r.ok;
	}

	async function saveSetting(key: string, value: unknown) {
		await api('PUT', `/api/settings/${encodeURIComponent(key)}`, { value });
	}
	async function revertSetting(key: string) {
		await api('DELETE', `/api/settings/${encodeURIComponent(key)}`);
	}
	function onNumberChange(key: string, e: Event) {
		const v = parseFloat((e.target as HTMLInputElement).value);
		if (!isNaN(v)) saveSetting(key, v);
	}

	// ---- jobs ----
	function runningJob(kind: string) {
		return data.activeJobs.find((j: { kind: string }) => j.kind === kind);
	}
	let backfillFrom = '';
	let backfillDevices = '';
	let rebuildFrom = '';
	let rebuildDevices = '';

	// The worker does epoch arithmetic on from_fixtime — accept an ISO date or
	// raw epoch seconds here and always send a number.
	function parseFixtime(s: string): number | undefined {
		const t = s.trim();
		if (!t) return undefined;
		const n = Number(t);
		if (!isNaN(n) && n > 1e9) return n;
		const ms = Date.parse(t);
		return isNaN(ms) ? undefined : ms / 1000;
	}
	function parseDeviceIds(s: string): number[] {
		return s
			.replace(/[[\]]/g, '')
			.split(',')
			.map((x) => parseInt(x.trim()))
			.filter((n) => !isNaN(n));
	}
	function rangeParams(from: string, devices: string): Record<string, unknown> {
		const p: Record<string, unknown> = {};
		const ts = parseFixtime(from);
		if (ts !== undefined) p.from_fixtime = ts;
		const ids = parseDeviceIds(devices);
		if (ids.length) p.device_ids = ids;
		return p;
	}

	function jobParams(kind: string): Record<string, unknown> {
		if (kind === 'pruner.backfill') return rangeParams(backfillFrom, backfillDevices);
		if (kind === 'pruner.rebuild') return rangeParams(rebuildFrom, rebuildDevices);
		return {};
	}

	async function queueJob(kind: string) {
		if (kind === 'pruner.rebuild') {
			const scope = parseDeviceIds(rebuildDevices).length ? 'the selected devices' : 'all devices';
			if (
				!confirm(
					`Rebuild the tracks of ${scope}? The processed tracks are deleted and built again from ` +
						`${rebuildFrom.trim() || 'the beginning of history'}. This runs long.`
				)
			)
				return;
		}
		if (kind === 'fuposta.rebuild') {
			if (
				!confirm(
					'Rebuild the statistics? The traffic statistics of all devices are deleted and built ' +
						'again from the tracks. This runs long.'
				)
			)
				return;
		}
		await api('POST', '/api/jobs', { kind, params: jobParams(kind) });
	}

	// ---- tiers (pruner only) ----
	let tiers = data.tiers.map((t) => ({ ...t }));
	let tiersDirty = false;
	$: if (!tiersDirty) tiers = data.tiers.map((t) => ({ ...t }));

	function tierChanged() {
		tiersDirty = true;
	}
	function addTier() {
		// Keys are log2(distance_m), so a new tier is added at the FINE end: one
		// exponent below the current finest, with the matching distance.
		const finest = Math.min(4, ...tiers.map((t: { log2M: number }) => t.log2M));
		tiers = [
			...tiers,
			{ log2M: finest - 1, distanceM: 2 ** (finest - 1), timeMin: 1, minZoom: 22 }
		];
		tiersDirty = true;
	}
	function removeTier(i: number) {
		tiers = tiers.filter((_, idx) => idx !== i);
		tiersDirty = true;
	}
	function resetTiers() {
		tiers = data.tierDefaults.map((t) => ({ ...t }));
		tiersDirty = true;
	}
	function discardTiers() {
		tiersDirty = false;
		tiers = data.tiers.map((t) => ({ ...t }));
	}
	async function saveTiers() {
		if (await api('PUT', '/api/tiers', { tiers })) tiersDirty = false;
	}
	function serves(t: { minZoom: number }): string {
		const higher = tiers
			.map((x: { minZoom: number }) => x.minZoom)
			.filter((z: number) => z > t.minZoom)
			.sort((a: number, b: number) => a - b)[0];
		return higher === undefined ? `z${t.minZoom} – max` : `z${t.minZoom} – z${higher - 1}`;
	}

	/** What the worker does, in one plain line; SVC_SUB is the technical text beside it. */
	const SVC_PLAIN: Record<string, string> = {
		loader: 'Fetches new positions from Traccar and keeps the raw position buffer.',
		pruner: 'Turns loaded positions into the tracks the map draws at each zoom level.',
		fuposta: 'Builds the traffic statistics (h3) from the tracks of devices that take part.'
	};
	/** A job's plain title and what it does; the kind and KIND_DESC are the internal texts. */
	const KIND_PLAIN: Record<string, { title: string; help: string }> = {
		'loader.fetch': {
			title: 'Fetch positions',
			help: 'Loads a range of positions from Traccar again.'
		},
		'pruner.run': {
			title: 'Process new positions',
			help: 'Runs by itself at every interval while track processing is on.'
		},
		'pruner.backfill': {
			title: 'Reprocess a range',
			help: 'Processes the tracks of a period or of some devices again, in place.'
		},
		'pruner.rebuild': {
			title: 'Rebuild all tracks',
			help: 'Deletes the processed tracks and builds them again from the raw positions. Runs long.'
		},
		'fuposta.rebuild': {
			title: 'Rebuild the statistics',
			help: 'Deletes the traffic statistics and builds them again from the tracks. Runs long.'
		}
	};

	const SVC_SUB: Record<string, string> = {
		pruner:
			'Tune the pruner and trigger admin-level rebuilds. Pipeline per band: despike pre-pass (E11: accuracy ceiling, implied-vs-device, dwell-excursion bracket) → robust two-state machine → chained LOD levels into km_pruned. The incremental prune runs continuously; snapshot rule: settings and tiers apply at the next run start, never mid-run.',
		fuposta:
			'The fuposta container is a continuous h3 ingestor plus a read-only Flask API (:5000). The line-hex engine reads km_pruned (post-despike, id-cursor) and UPSERTs km_h3_agg + coarse pre-rolls every tick — true per-cell occupancy, distance, accel/brake; no ingest-time speed floor (low speeds are a read-time filter). h3_mode (heavy = per-device + time-of-week into km_h3_stats; light = device-blind, hour-of-day, the default) is read live — flipping it triggers a background rebuild, and the worker card shows the mode the ingestor is actually running. Settings only, no manual jobs or schedules.'
	};

	const KIND_DESC: Record<string, string> = {
		'pruner.run':
			'Continuous — the worker drains new positions from the stored cursor every tick while enabled. Reads pruner.* + km_tiers at each run start.',
		'pruner.backfill':
			'Re-prune a historical range or device set in place (band delete-and-replace, no wipe). A per-device rebuild shortcut in stats views enqueues the same job — one history.',
		'pruner.rebuild':
			'Destructive. Wipes km_pruned + cursor for the device set (ALL when empty), then re-prunes from from_fixtime (or full history). The result contains exactly the rebuilt window. Required after a tier change (mixed-era rule).'
	};

	// Per-device + purge kinds are not queued from this page
	$: visibleKinds = data.kinds.filter((k: { kind: string }) => !k.kind.endsWith('.purge_device'));
</script>

<svelte:head>
	<title>KalaMaps - Services · {data.svc}</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>
			Services <span class="dim">· {data.svc.charAt(0).toUpperCase() + data.svc.slice(1)}</span>
		</h3>
		<span class="admin-chip"><span class="material-icons">lock</span>Admin</span>
	</div>
	<p class="ch-sub">{SVC_PLAIN[data.svc] ?? ''}</p>
	{#if SVC_SUB[data.svc]}<p class="ch-sub internal">{SVC_SUB[data.svc]}</p>{/if}

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<!-- Status -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Status</h4>
				<span class="src">km_workers · live</span>
			</div>
			{#if worker}
				<span class="rhs">{worker.health ?? (worker.alive ? 'alive' : 'dead')}</span>
			{/if}
		</div>
		{#if !statusLoaded}
			<div class="notice">
				<span class="material-icons">hourglass_empty</span>
				<span>Loading status…</span>
			</div>
		{:else if !worker}
			<div class="notice">
				<span class="material-icons">power_off</span>
				<span>No heartbeat yet — the {data.svc} worker has not reported to km_workers.</span>
			</div>
		{:else}
			<div class="workers">
				<WorkerCard {worker} />
				{#if outputTable}
					<div class="wcard">
						<div class="wcard-top">
							<span class="material-icons" style="font-size:15px;color:var(--km-text-muted)"
								>dns</span
							>
							<span class="wname">{outputTable.name}</span>
						</div>
						<div class="wmeta">
							<div class="wmeta-row">
								<span class="k">Rows (est.)</span>
								<span class="v"
									>{outputTable.rows === null
										? '—'
										: outputTable.rows.toLocaleString('en-CH')}</span
								>
							</div>
							<div class="wmeta-row">
								<span class="k">Latest</span><span class="v">{ago(outputTable.latestFixtime)}</span>
							</div>
						</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Settings -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Settings</h4>
				<span class="src">km_settings · {data.svc}.* · rendered from SettingSchema</span>
			</div>
			<span class="rhs"
				><span>{data.schema.length} keys · {data.overrides.length} overridden</span></span
			>
		</div>
		{#each data.schema as s (s.key)}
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
								on:change={(e) => saveSetting(s.key, e.currentTarget.checked)}
							/>
							<span class="track"></span><span class="thumb"></span>
						</label>
					{:else if s.type === 'number'}
						<div style="display:flex;align-items:center;gap:8px;">
							<input
								class="num"
								type="number"
								step="any"
								value={effective(s.key)}
								disabled={busy}
								on:change={(e) => onNumberChange(s.key, e)}
							/>
						</div>
					{:else if s.type === 'enum'}
						<select
							class="paramctl"
							style="width:200px"
							disabled={busy}
							value={effective(s.key) ?? s.default}
							on:change={(e) => saveSetting(s.key, e.currentTarget.value)}
						>
							{#each s.enum ?? [] as opt (opt)}
								<option value={opt}>{opt}</option>
							{/each}
						</select>
					{/if}
					<span class="state">
						{#if o}
							<span class="override">Override</span> ·
							<button class="revert" on:click={() => revertSetting(s.key)}>revert</button>
						{:else}
							Using default · <span class="mono">{JSON.stringify(s.default)}</span>
						{/if}
					</span>
				</div>
			</div>
		{/each}
		{#if data.svc === 'fuposta'}
			<div class="notice">
				<span class="material-icons">shield</span>
				<span>
					Other ingestor knobs are env-class and restart-bound — <code>INGESTOR_CHUNK_SIZE</code>,
					<code>INGESTOR_SLEEP_S</code>, and the structural <code>INGESTOR_H3_RES</code> (changing it
					invalidates the whole table). They display read-only under System and never graduate to a setting.
				</span>
			</div>
		{/if}
	</div>

	<!-- Run jobs -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Run jobs</h4>
				<span class="src">km_jobs · {data.svc} owns these kinds</span>
			</div>
			<span class="rhs internal"><span>POST /api/jobs</span></span>
		</div>
		{#each visibleKinds as k (k.kind)}
			{@const running = runningJob(k.kind)}
			<div class="act-row">
				<div class="act-info">
					<div class="act-kind">
						{KIND_PLAIN[k.kind]?.title ?? k.kind}
						{#if KIND_PLAIN[k.kind]}<span class="ikey internal">{k.kind}</span>{/if}
					</div>
					<div class="act-desc">{KIND_PLAIN[k.kind]?.help ?? KIND_DESC[k.kind] ?? ''}</div>
					{#if KIND_PLAIN[k.kind] && KIND_DESC[k.kind]}
						<div class="act-desc internal">{KIND_DESC[k.kind]}</div>
					{/if}
					{#if k.kind === 'pruner.backfill'}
						<div class="act-params">
							<input
								class="paramctl"
								bind:value={backfillFrom}
								placeholder="from_fixtime — e.g. 2026-05-01T00:00Z"
							/>
							<input
								class="paramctl"
								bind:value={backfillDevices}
								placeholder="device_ids — e.g. 12, 47"
							/>
						</div>
					{:else if k.kind === 'pruner.rebuild'}
						<div class="act-params">
							<input
								class="paramctl"
								bind:value={rebuildFrom}
								placeholder="from_fixtime — empty = full history"
							/>
							<input
								class="paramctl"
								bind:value={rebuildDevices}
								placeholder="device_ids — empty = ALL devices"
							/>
						</div>
					{/if}
				</div>
				<div class="act-ctl">
					{#if running}
						<span class="run-now">
							<span class="dot"></span>{running.status === 'running' ? 'Running' : 'Queued'}
							#{running.id}
							{#if running.progress?.pct !== undefined}· {running.progress.pct}%{/if}
						</span>
						<button
							class="btn btn-run"
							disabled
							title="Identical kind already queued/running — 409"
						>
							Queued / running
						</button>
					{:else if k.kind === 'pruner.rebuild' || k.kind === 'fuposta.rebuild'}
						<button
							class="btn btn-run btn-danger-ghost"
							disabled={busy}
							on:click={() => queueJob(k.kind)}
						>
							<span class="material-icons">warning</span>Rebuild…
						</button>
					{:else}
						<button class="btn btn-run" disabled={busy} on:click={() => queueJob(k.kind)}>
							<span class="material-icons">play_arrow</span>Queue
						</button>
					{/if}
				</div>
			</div>
		{:else}
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					No manual job triggers — fuposta refreshes its materialized views on the ingestor's own
					timer and purges opted-out devices on its devscan.
				</span>
			</div>
		{/each}
	</div>

	<!-- Cadence -->
	{#if data.svc === 'pruner'}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>Cadence</h4>
					<span class="src">continuous worker — not a scheduled job</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					The incremental prune is continuous — the worker drains new positions from the cursor
					every tick while <code>pruner.enabled</code> is on, re-reading <code>pruner.*</code> +
					<code>km_tiers</code> at each run start. Pause it with the
					<code>pruner.enabled</code> toggle above.
				</span>
			</div>
		</div>
	{:else if data.svc === 'fuposta'}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>Automation</h4>
					<span class="src">self-managed</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					fuposta runs itself — it refreshes its materialized views on the ingestor's own internal
					timer and reconciles device opt-outs on its devscan, so there is nothing to schedule here.
					To reprocess a device, opt it out and back in — the ingestor rebuilds its h3 from raw on
					the next devscan.
				</span>
			</div>
		</div>
	{:else}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>Cadence</h4>
					<span class="src">continuous worker — not a scheduled job</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					The loader polls every device each tick (<code>loader.tick_seconds</code>) and drains
					catch-up work round-robin between ticks. Backfills and full-history pulls are demand jobs
					(<code>loader.fetch</code>, above), not timers — there is nothing to schedule.
				</span>
			</div>
		</div>
	{/if}

	<!-- LOD tiers (pruner only) -->
	{#if data.svc === 'pruner'}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>LOD tiers</h4>
					<span class="src">km_tiers · add / remove freely · picked up next run</span>
				</div>
				<span class="rhs">
					<button
						class="reset-link"
						title="Restore the bootstrap-seeded 13-tier ladder"
						on:click={resetTiers}
					>
						<span class="material-icons">restart_alt</span>Reset to default
					</button>
				</span>
			</div>
			<div class="tscroll">
				<table class="dtable">
					<thead>
						<tr>
							<th style="width:64px">LOD</th>
							<th class="num">Distance (m)</th>
							<th class="num">Time (min)</th>
							<th class="num">Min zoom</th>
							<th style="width:110px">Serves</th>
							<th style="width:44px"></th>
						</tr>
					</thead>
					<tbody>
						{#each tiers as t, i (i)}
							<tr>
								<td><span class="lodtag">{t.log2M}</span></td>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										step="any"
										bind:value={t.distanceM}
										on:input={tierChanged}
									/></td
								>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										step="any"
										bind:value={t.timeMin}
										on:input={tierChanged}
									/></td
								>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										bind:value={t.minZoom}
										on:input={tierChanged}
									/></td
								>
								<td
									><span class="mono" style="font-size:11.5px;color:var(--km-text-dim)"
										>{serves(t)}</span
									></td
								>
								<td class="num">
									<button class="trow-x" title="Remove tier" on:click={() => removeTier(i)}>
										<span class="material-icons">close</span>
									</button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<button class="add-row-btn" on:click={addTier}
				><span class="material-icons">add</span>Add tier</button
			>
			<div class="notice">
				<span class="material-icons">info</span>
				<span>
					Add or remove tiers freely — replace-all save validates unique lod/min_zoom and monotonic
					distance/time. The pruner picks up the new pyramid at its next run start (snapshot rule),
					and the MVT endpoint maps zoom→tier from it. Reset to default restores the seeded 13-tier
					ladder.
				</span>
			</div>
			{#if tiersDirty}
				<div class="set-footer">
					<span class="dirty"><span class="material-icons">edit</span>tiers changed</span>
					<span class="spacer"></span>
					<button class="btn btn-ghost" on:click={discardTiers}>Discard</button>
					<button class="btn btn-accent" disabled={busy} on:click={saveTiers}>Save changes</button>
				</div>
			{/if}
		</div>
	{/if}
</div>
