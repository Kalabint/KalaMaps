<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { ago, apiFetch, makeSettingsResolvers } from '$lib/utils/settingsPage';
	import { onMount } from 'svelte';
	import WorkerCard from '$lib/components/WorkerCard.svelte';
	import DeviceMultiSelect from '$lib/components/DeviceMultiSelect.svelte';
	import { DATA_STATE, plainValue, runState } from '$lib/utils/workerDetail';
	import {
		deviceChoices,
		deviceCount,
		fetchParams,
		prunerParams,
		rebuildConfirmText
	} from '$lib/utils/jobInputs';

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
	/** What each service's output table holds; the table name is the internal name. */
	const TABLE_TITLE: Record<string, string> = {
		km_positions: 'Loaded positions',
		km_pruned: 'Map positions',
		km_h3_agg: 'Statistics'
	};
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
	// Job inputs: days from native date fields, devices by number (see jobInputs).
	let fetchFrom = '';
	let fetchTo = '';
	let fetchDevices: number[] = [];
	let backfillFrom = '';
	let backfillDevices: number[] = [];
	let rebuildFrom = '';
	let rebuildDevices: number[] = [];
	$: choices = deviceChoices(data.devices, data.serverNames);

	function jobParams(kind: string): { params: Record<string, unknown> } | { error: string } {
		if (kind === 'loader.fetch') return fetchParams(fetchFrom, fetchTo, fetchDevices);
		if (kind === 'pruner.backfill') return { params: prunerParams(backfillFrom, backfillDevices) };
		if (kind === 'pruner.rebuild') return { params: prunerParams(rebuildFrom, rebuildDevices) };
		return { params: {} };
	}

	async function queueJob(kind: string) {
		const p = jobParams(kind);
		if ('error' in p) {
			errorMsg = p.error;
			return;
		}
		if (kind === 'pruner.rebuild') {
			if (!confirm(rebuildConfirmText(rebuildFrom, deviceCount(choices, rebuildDevices)))) return;
		}
		if (kind === 'fuposta.rebuild') {
			if (
				!confirm(
					'Rebuild the statistics? The traffic statistics of all devices are deleted and built ' +
						'again from the map positions. This runs long.'
				)
			)
				return;
		}
		await api('POST', '/api/jobs', { kind, params: p.params });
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
		loader: 'Fetches new positions from Traccar and stores them.',
		pruner: 'Picks from the loaded positions the ones the map draws at each zoom level.',
		fuposta: 'Builds the traffic statistics (h3) from the map positions of devices that take part.'
	};
	/** A job's plain title and what it does; the kind and KIND_DESC are the internal texts. */
	const KIND_PLAIN: Record<string, { title: string; help: string }> = {
		'loader.fetch': {
			title: 'Fetch positions',
			help:
				'Loads positions from Traccar again. Without a start date it takes the last 365 days, ' +
				'without an end date up to now, without devices every device whose history is on.'
		},
		'pruner.run': {
			title: 'Prune new positions',
			help: 'Runs by itself at every interval while pruning is on.'
		},
		'pruner.backfill': {
			title: 'Prune a range again',
			help:
				'Replaces the map positions step by step, newest first. Without a date it starts at the ' +
				'first position, without devices it takes all of them.'
		},
		'pruner.rebuild': {
			title: 'Rebuild the map positions',
			help:
				'Deletes the map positions and prunes the loaded positions again: from the date on, or ' +
				'from the beginning without one; without devices, for all of them. What lies before ' +
				'the date or is no longer loaded is gone from the map. Runs long.'
		},
		'fuposta.rebuild': {
			title: 'Rebuild the statistics',
			help: 'Deletes the traffic statistics and builds them again from the map positions. Runs long.'
		}
	};

	const SVC_SUB: Record<string, string> = {
		pruner:
			'Tune the pruner and trigger admin-level rebuilds. Pipeline per band: despike pre-pass (E11: accuracy ceiling, implied-vs-device, dwell-excursion bracket) → robust two-state machine → chained LOD levels into km_pruned. The incremental prune runs continuously; snapshot rule: settings and tiers apply at the next run start, never mid-run.',
		fuposta:
			'The fuposta container is a continuous h3 ingestor plus a read-only Flask API (:5000). The line-hex engine reads km_pruned (post-despike, id-cursor) and UPSERTs km_h3_agg + coarse pre-rolls every tick — true per-cell occupancy, distance, accel/brake; no ingest-time speed floor (low speeds are a read-time filter). h3_mode (heavy = per-device + time-of-week into km_h3_stats; light = device-blind, hour-of-day, the default) is read live — flipping it triggers a background rebuild, and the worker card shows the mode the ingestor is actually running. One manual job: the full rebuild.'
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
				<span class="rhs">{worker.health ? DATA_STATE[worker.health] : runState(worker.alive)}</span
				>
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
				<span>The {data.svc} worker has not reported yet.</span>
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
							<span class="wname">{TABLE_TITLE[outputTable.name] ?? outputTable.name}</span>
							{#if TABLE_TITLE[outputTable.name]}<span class="ikey internal"
									>{outputTable.name}</span
								>{/if}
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
			<span class="rhs internal"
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
							<span class="override">Changed</span> ·
							<button class="revert" on:click={() => revertSetting(s.key)}>reset</button>
						{:else}
							Default: {plainValue(s.default)}
						{/if}
					</span>
				</div>
			</div>
		{/each}
		{#if data.svc === 'fuposta'}
			<div class="notice internal">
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
					{#if k.kind === 'loader.fetch'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><input
									class="paramctl"
									type="date"
									bind:value={fetchFrom}
									max={fetchTo || undefined}
								/></label
							>
							<label class="pdate"
								><span>To</span><input
									class="paramctl"
									type="date"
									bind:value={fetchTo}
									min={fetchFrom || undefined}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="fetchDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (fetchDevices = e.detail)}
								/>
							</div>
						</div>
					{:else if k.kind === 'pruner.backfill'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><input
									class="paramctl"
									type="date"
									bind:value={backfillFrom}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="backfillDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (backfillDevices = e.detail)}
								/>
							</div>
						</div>
					{:else if k.kind === 'pruner.rebuild'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><input
									class="paramctl"
									type="date"
									bind:value={rebuildFrom}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="rebuildDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (rebuildDevices = e.detail)}
								/>
							</div>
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
						<button class="btn btn-run" disabled title="Already queued or running">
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
		{/each}
	</div>

	<!-- Cadence -->
	{#if data.svc === 'pruner'}
		<div class="blk internal">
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
		<div class="blk internal">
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
					timer and reconciles device opt-outs on its devscan. A device that leaves the statistics
					queues the full rebuild by itself; the same rebuild can be queued above.
				</span>
			</div>
		</div>
	{:else}
		<div class="blk internal">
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
					<button class="reset-link" title="Restore the default tiers" on:click={resetTiers}>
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
					Changes apply from the next run. Run “Rebuild the map positions” afterwards: positions
					pruned before the change keep the old tiers.
				</span>
			</div>
			<div class="notice internal">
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
