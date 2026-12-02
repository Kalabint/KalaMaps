<script lang="ts">
	import { onMount } from 'svelte';
	import { ago, apiFetch, makeSettingsResolvers } from '$lib/utils/settingsPage';
	import WorkerCard from '$lib/components/WorkerCard.svelte';
	import {
		MAP_CENTRE_KEYS,
		MAP_CENTRE_DESCRIPTION,
		formatLatLon,
		parseLatLon
	} from '$lib/utils/mapCentre';

	export let data;

	interface Worker {
		name: string;
		alive: boolean;
		ageS: number;
		version: string;
		detail: Record<string, unknown>;
		// derived workers (fuposta) carry a 3-state freshness; heartbeat workers don't
		health?: 'fresh' | 'behind' | 'stale';
	}

	interface Table {
		name: string;
		rows: number | null;
		latestFixtime: string | null;
	}

	// Live telemetry is NOT server-rendered — it is polled from the same JSON
	// API the load used to call. `loaded` distinguishes "still fetching" (stub)
	// from "fetched, genuinely empty" (the no-workers notice). The first poll
	// fires immediately on mount, so the stub shows for one fetch, not POLL_MS.
	let workers: Worker[] = [];
	let tables: Table[] = [];
	let loaded = false;
	const POLL_MS = 5000;

	async function refresh() {
		if (typeof document !== 'undefined' && document.hidden) return;
		try {
			const [w, t] = await Promise.all([
				fetch('/api/status/workers').then((r) => r.json()),
				fetch('/api/status/tables').then((r) => r.json())
			]);
			workers = w.workers;
			tables = t.tables;
			loaded = true;
		} catch {
			// transient fetch failure — keep the last good values, try again next tick
		}
	}

	onMount(() => {
		refresh();
		const id = setInterval(refresh, POLL_MS);
		return () => clearInterval(id);
	});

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

	$: aliveCount = workers.filter((w: { alive: boolean }) => w.alive).length;
	$: deadCount = workers.length - aliveCount;
</script>

<svelte:head>
	<title>KalaMaps - System</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>System</h3>
		{#if data.isAdmin}
			<span class="admin-chip"><span class="material-icons">lock</span>Admin</span>
		{/if}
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
				<span class="rhs"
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
								<span class="override">Override</span> ·
								<button class="revert" on:click={revertCentre}>revert</button>
							{:else}
								Using default · <span class="mono">{centreDefault}</span>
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
								<span class="override">Override</span> ·
								<button
									class="revert"
									on:click={() => api('DELETE', `/api/settings/${encodeURIComponent(s.key)}`)}
								>
									revert
								</button>
							{:else}
								Using default · <span class="mono">{JSON.stringify(s.default)}</span>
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
				<h4>Workers</h4>
				<span class="src">km_workers · liveness</span>
			</div>
			<span class="rhs">{aliveCount} alive · {deadCount} dead</span>
		</div>
		{#if !loaded}
			<div class="stub">Loading…</div>
		{:else if workers.length === 0}
			<div class="notice">
				<span class="material-icons">power_off</span>
				<span
					>No workers have heartbeated yet — km_workers is empty until the pruner / fuposta workers
					integrate the contract.</span
				>
			</div>
		{:else}
			<div class="workers">
				{#each workers as w (w.name)}
					<WorkerCard worker={w} />
				{/each}
			</div>
		{/if}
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
</style>
