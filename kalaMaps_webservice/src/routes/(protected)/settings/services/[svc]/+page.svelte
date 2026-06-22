<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';

	export let data;

	// Live status (worker heartbeat + output-table freshness) is LAZY-loaded client-side
	// from the lightweight /api/status feeds — NOT the page load, whose km_h3_stats /
	// big-table scans would otherwise block the whole page. Poll while open; mirrors the
	// System page. (invalidateAll() is still used after a settings edit — see api().)
	interface WorkerCard {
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
	let worker: WorkerCard | null = null;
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
					(x: WorkerCard) => x.name === data.svc || x.name.startsWith(data.svc + '-')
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
		refreshStatus();
		const id = setInterval(refreshStatus, 5000);
		return () => clearInterval(id);
	});

	function ago(iso: string | null): string {
		if (!iso) return '—';
		const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
		if (s < 60) return `${s}s ago`;
		if (s < 3600) return `${Math.round(s / 60)}m ago`;
		if (s < 86400) return `${Math.round(s / 3600)}h ago`;
		return `${Math.round(s / 86400)}d ago`;
	}

	// Derived workers (fuposta, inferred from h3 freshness) carry a 3-state health;
	// heartbeat workers only have the binary alive/dead.
	interface WorkerLike {
		alive: boolean;
		health?: 'fresh' | 'behind' | 'stale';
	}
	function workerDotClass(w: WorkerLike): 'alive' | 'behind' | 'dead' {
		if (w.health) return w.health === 'fresh' ? 'alive' : w.health === 'behind' ? 'behind' : 'dead';
		return w.alive ? 'alive' : 'dead';
	}
	function workerLabel(w: WorkerLike): string {
		return w.health ?? (w.alive ? 'alive' : 'dead');
	}

	let errorMsg = '';
	let busy = false;

	// ---- settings editing (staged locally, saved per key) ----
	function overrideFor(key: string) {
		return data.overrides.find((o: { key: string }) => o.key === key);
	}
	function effective(key: string): unknown {
		const o = overrideFor(key);
		if (o) return o.value;
		return data.schema.find((s: { key: string }) => s.key === key)?.default;
	}

	async function api(method: string, path: string, body?: unknown): Promise<boolean> {
		busy = true;
		errorMsg = '';
		const res = await fetch(path, {
			method,
			headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
			body: body !== undefined ? JSON.stringify(body) : undefined
		});
		busy = false;
		if (!res.ok) {
			const e = await res.json().catch(() => null);
			errorMsg = e?.message ?? e?.error ?? `${res.status} ${res.statusText}`;
			return false;
		}
		await invalidateAll();
		return true;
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
	let analyzeRerun: 'auto' | 'all' = 'auto';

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
		if (kind === 'mobista.analyze_all') return { rerun: analyzeRerun };
		return {};
	}

	async function queueJob(kind: string) {
		if (kind === 'pruner.rebuild') {
			const scope = parseDeviceIds(rebuildDevices).length ? 'the selected devices' : 'ALL devices';
			if (
				!confirm(
					`Rebuild WIPES km_pruned for ${scope} and re-prunes from ` +
						`${rebuildFrom.trim() || 'the beginning of history'}. This runs long. Continue?`
				)
			)
				return;
		}
		await api('POST', '/api/jobs', { kind, params: jobParams(kind) });
	}

	// ---- schedules ----
	const PRESETS: { label: string; cron: string }[] = [
		{ label: 'Hourly', cron: '0 * * * *' },
		{ label: 'Nightly', cron: '0 2 * * *' },
		{ label: 'Weekly', cron: '0 3 * * 0' }
	];
	let addingSchedule = false;
	let newKind = '';
	let newCron = '0 2 * * *';

	$: schedulableKinds = data.kinds.filter((k: { schedulable: boolean }) => k.schedulable);

	async function addSchedule() {
		if (!newKind) return;
		const params = newKind === 'mobista.analyze_all' ? { rerun: 'auto' } : {};
		if (await api('POST', '/api/schedules', { kind: newKind, cron: newCron, params })) {
			addingSchedule = false;
		}
	}
	async function setScheduleCron(
		s: { id: number; kind: string; params: unknown; enabled: boolean },
		cron: string
	) {
		await api('PUT', `/api/schedules/${s.id}`, { ...s, cron });
	}
	async function toggleSchedule(s: {
		id: number;
		kind: string;
		params: unknown;
		cron: string;
		enabled: boolean;
	}) {
		await api('PUT', `/api/schedules/${s.id}`, { ...s, enabled: !s.enabled });
	}
	async function deleteSchedule(id: number) {
		await api('DELETE', `/api/schedules/${id}`);
	}
	async function runScheduleNow(s: { kind: string; params: Record<string, unknown> }) {
		await api('POST', '/api/jobs', { kind: s.kind, params: s.params });
	}

	// ---- tiers (pruner only) ----
	let tiers = data.tiers.map((t) => ({ ...t }));
	let tiersDirty = false;
	$: if (!tiersDirty) tiers = data.tiers.map((t) => ({ ...t }));

	function tierChanged() {
		tiersDirty = true;
	}
	function addTier() {
		const maxLod = Math.max(-1, ...tiers.map((t: { lodLevel: number }) => t.lodLevel));
		tiers = [...tiers, { lodLevel: maxLod + 1, distanceM: 1, timeMin: 1, minZoom: 22 }];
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

	const SVC_SUB: Record<string, string> = {
		pruner:
			'Tune the pruner and trigger admin-level rebuilds. Pipeline per band: despike pre-pass (E11: accuracy ceiling, implied-vs-device, dwell-excursion bracket) → robust two-state machine → chained LOD levels into km_pruned. The incremental prune runs continuously; snapshot rule: settings and tiers apply at the next run start, never mid-run.',
		fuposta:
			'The fuposta container is a continuous h3 ingestor plus a read-only Flask API (:5000). It self-manages — matview refresh on its own timer, opt-out purges on its devscan — so it exposes settings only, no manual jobs or schedules.',
		mobista:
			'The mobista sidecar (:5001) runs a 14-pass analysis. Per-device recalc is triggered from stats views; Services owns the fleet-wide run and its schedule.'
	};

	const KIND_DESC: Record<string, string> = {
		'pruner.run':
			'Continuous — the worker drains new positions from the stored cursor every tick while enabled. Reads pruner.* + km_tiers at each run start.',
		'pruner.backfill':
			'Re-prune a historical range or device set in place (band delete-and-replace, no wipe). A per-device rebuild shortcut in stats views enqueues the same job — one history.',
		'pruner.rebuild':
			'Destructive. Wipes km_pruned + cursor for the device set (ALL when empty), then re-prunes from from_fixtime (or full history). The result contains exactly the rebuilt window. Required after a tier change (mixed-era rule).',
		'mobista.analyze_all':
			'Fleet-wide analysis. auto resumes only missing passes (cheap, via pass_status); all invalidates and rebuilds every device.'
	};

	// Per-device + purge kinds are not queued from this page
	$: visibleKinds = data.kinds.filter(
		(k: { kind: string }) => !k.kind.endsWith('.purge_device') && k.kind !== 'mobista.analyze'
	);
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
	<p class="ch-sub">{SVC_SUB[data.svc]}</p>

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
				<span class="rhs">{workerLabel(worker)}</span>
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
			{@const dot = workerDotClass(worker)}
			<div class="workers">
				<div class="wcard" class:dead={dot === 'dead'}>
					<div class="wcard-top">
						<span
							class="sdot"
							class:alive={dot === 'alive'}
							class:behind={dot === 'behind'}
							class:dead={dot === 'dead'}
						></span>
						<span class="wname">{worker.name}</span>
						<span class="ver">{worker.version}</span>
					</div>
					<div class="wmeta">
						<div class="wmeta-row">
							<span class="k">Status</span>
							<span
								class="v"
								class:alive={dot === 'alive'}
								class:behind={dot === 'behind'}
								class:dead={dot === 'dead'}>{workerLabel(worker)}</span
							>
						</div>
						<div class="wmeta-row">
							<span class="k">Last seen</span><span class="v">{worker.ageS}s ago</span>
						</div>
						{#each Object.entries(worker.detail) as [k, v] (k)}
							<div class="wmeta-row"><span class="k">{k}</span><span class="v">{v}</span></div>
						{/each}
					</div>
				</div>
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
						<span class="kkey"
							><span class="ns">{data.svc}.</span>{s.key.slice(data.svc.length + 1)}</span
						>
						<span class="cbadge">{s.consumer}</span>
					</div>
					<div class="desc">{s.description}</div>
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
		{#if data.svc === 'mobista'}
			<div class="notice">
				<span class="material-icons">info</span>
				<span>
					Staypoint thresholds are not settings — changing them invalidates derived data, so they
					ride along as a job param with a recompute, never ambient state.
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
			<span class="rhs"><span>POST /api/jobs</span></span>
		</div>
		{#each visibleKinds as k (k.kind)}
			{@const running = runningJob(k.kind)}
			<div class="act-row">
				<div class="act-info">
					<div class="act-kind">{k.kind}</div>
					<div class="act-desc">{KIND_DESC[k.kind] ?? ''}</div>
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
					{:else if k.kind === 'mobista.analyze_all'}
						<div class="act-params">
							<span style="font-size:11.5px;color:var(--km-text-dim)">rerun</span>
							<div class="seg">
								<button class:on={analyzeRerun === 'auto'} on:click={() => (analyzeRerun = 'auto')}
									>auto</button
								>
								<button class:on={analyzeRerun === 'all'} on:click={() => (analyzeRerun = 'all')}
									>all</button
								>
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
						<button
							class="btn btn-run"
							disabled
							title="Identical kind already queued/running — 409"
						>
							Queued / running
						</button>
					{:else if k.kind === 'pruner.rebuild'}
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
		{#if data.svc === 'mobista'}
			<div class="notice">
				<span class="material-icons">person_pin_circle</span>
				<span>
					Per-device <code>mobista.analyze</code> is not here — users trigger their own device from a
					stats view. Both paths converge on one km_jobs history.
				</span>
			</div>
		{/if}
	</div>

	<!-- Cadence / Schedules -->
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
					<code>km_tiers</code> at each run start. It is not a cron job, so it has no
					<code>km_schedules</code> row — that table is only for the periodic batch services. Pause
					it with the <code>pruner.enabled</code> toggle above.
				</span>
			</div>
		</div>
	{:else if data.svc === 'fuposta'}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>Automation</h4>
					<span class="src">self-managed — no km_schedules rows</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					fuposta runs itself — it refreshes its materialized views on the ingestor's own internal
					timer (not a <code>km_schedules</code> row) and reconciles device opt-outs on its devscan,
					so there is nothing to schedule here. To reprocess a device, opt it out and back in — the ingestor
					rebuilds its h3 from raw on the next devscan.
				</span>
			</div>
		</div>
	{:else}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>Schedules</h4>
					<span class="src">km_schedules · workers self-enqueue when due</span>
				</div>
				<span class="rhs"><span>replaces pg_cron for {data.svc}</span></span>
			</div>
			{#each data.schedules as s (s.id)}
				<div class="sched-row">
					<div class="sched-main">
						<span class="sched-kind">{s.kind}</span>
						<input
							class="sched-cron"
							value={s.cron}
							on:change={(e) => setScheduleCron(s, e.currentTarget.value)}
						/>
						<div class="preset">
							{#each PRESETS as p (p.cron)}
								<button
									class="chip-sm"
									class:on={s.cron === p.cron}
									on:click={() => setScheduleCron(s, p.cron)}
								>
									{p.label}
								</button>
							{/each}
						</div>
						<span class="sched-when">
							{s.lastEnqueued
								? `last enqueued ${new Date(s.lastEnqueued).toLocaleString()}`
								: 'never enqueued'}
						</span>
					</div>
					<div class="sched-actions">
						<button
							class="en-pill"
							class:on={s.enabled}
							class:off={!s.enabled}
							on:click={() => toggleSchedule(s)}
						>
							{s.enabled ? 'Enabled' : 'Disabled'}
						</button>
						<button class="icon-btn" title="Run now" on:click={() => runScheduleNow(s)}>
							<span class="material-icons">play_arrow</span>
						</button>
						<button
							class="icon-btn danger"
							title="Delete schedule"
							on:click={() => deleteSchedule(s.id)}
						>
							<span class="material-icons">delete</span>
						</button>
					</div>
				</div>
			{/each}
			{#if addingSchedule}
				<div class="sched-row">
					<div class="sched-main">
						<select class="paramctl" style="flex:none;width:220px" bind:value={newKind}>
							<option value="" disabled>kind…</option>
							{#each schedulableKinds as k (k.kind)}
								<option value={k.kind}>{k.kind}</option>
							{/each}
						</select>
						<input class="sched-cron" bind:value={newCron} />
						<div class="preset">
							{#each PRESETS as p (p.cron)}
								<button
									class="chip-sm"
									class:on={newCron === p.cron}
									on:click={() => (newCron = p.cron)}
								>
									{p.label}
								</button>
							{/each}
						</div>
					</div>
					<div class="sched-actions">
						<button
							class="btn btn-accent"
							style="padding:6px 14px"
							disabled={!newKind || busy}
							on:click={addSchedule}
						>
							Add
						</button>
						<button
							class="btn btn-ghost"
							style="padding:6px 14px"
							on:click={() => (addingSchedule = false)}
						>
							Cancel
						</button>
					</div>
				</div>
			{:else}
				<button
					class="add-row-btn"
					on:click={() => ((addingSchedule = true), (newKind = schedulableKinds[0]?.kind ?? ''))}
				>
					<span class="material-icons">add</span>Add schedule
				</button>
			{/if}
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
						title="Restore the bootstrap-seeded 9-tier pyramid"
						on:click={resetTiers}
					>
						<span class="material-icons">restart_alt</span>Reset to default
					</button>
				</span>
			</div>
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
							<td><span class="lodtag">{t.lodLevel}</span></td>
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
			<button class="add-row-btn" on:click={addTier}
				><span class="material-icons">add</span>Add tier</button
			>
			<div class="notice">
				<span class="material-icons">info</span>
				<span>
					Add or remove tiers freely — replace-all save validates unique lod/min_zoom and monotonic
					distance/time. The pruner picks up the new pyramid at its next run start (snapshot rule),
					and the MVT endpoint maps zoom→lod from it. Reset to default restores the seeded 9-tier
					pyramid.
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
