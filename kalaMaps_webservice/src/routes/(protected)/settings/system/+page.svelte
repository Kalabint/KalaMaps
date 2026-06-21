<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';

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

	// Dot class: derived workers colour by health (fresh→alive/behind→behind/stale→dead),
	// heartbeat workers by the binary alive/dead.
	function dotClass(w: Worker): 'alive' | 'behind' | 'dead' {
		if (w.health) return w.health === 'fresh' ? 'alive' : w.health === 'behind' ? 'behind' : 'dead';
		return w.alive ? 'alive' : 'dead';
	}
	function statusLabel(w: Worker): string {
		if (w.health) return w.health;
		return w.alive ? 'alive' : 'dead';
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

	function overrideFor(key: string) {
		return data.overrides.find((o: { key: string }) => o.key === key);
	}
	function effective(key: string): unknown {
		const o = overrideFor(key);
		if (o) return o.value;
		return data.schema.find((s: { key: string }) => s.key === key)?.default;
	}

	async function api(method: string, path: string, body?: unknown) {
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
			errorMsg = e?.message ?? e?.error ?? `${res.status}`;
		}
		await invalidateAll();
	}

	function ago(iso: string | null): string {
		if (!iso) return '—';
		const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
		if (s < 60) return `${s}s ago`;
		if (s < 3600) return `${Math.round(s / 60)}m ago`;
		if (s < 86400) return `${Math.round(s / 3600)}h ago`;
		return `${Math.round(s / 86400)}d ago`;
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
		Read-only observation of the workers and tables — a worker is marked dead when now − last_seen
		exceeds 3× its tick interval. Replaces the manual psql health checks.{#if data.isAdmin}
			The editable webservice runtime setting is below.{/if}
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
					<h4>Webservice</h4>
					<span class="src">km_settings · webservice.*</span>
				</div>
				<span class="rhs"><span>{data.schema.length} key · editable</span></span>
			</div>
			{#each data.schema as s (s.key)}
				{@const o = overrideFor(s.key)}
				<div class="set-row" class:overridden={!!o}>
					<div class="set-info">
						<div class="keyline">
							<span class="kkey"
								><span class="ns">webservice.</span>{s.key.slice('webservice.'.length)}</span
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
									on:change={(e) =>
										api('PUT', `/api/settings/${encodeURIComponent(s.key)}`, {
											value: e.currentTarget.checked
										})}
								/>
								<span class="track"></span><span class="thumb"></span>
							</label>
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
					>No workers have heartbeated yet — km_workers is empty until the pruner / fuposta /
					mobista workers integrate the contract.</span
				>
			</div>
		{:else}
			<div class="workers">
				{#each workers as w (w.name)}
					{@const dot = dotClass(w)}
					<div class="wcard" class:dead={dot === 'dead'}>
						<div class="wcard-top">
							<span
								class="sdot"
								class:alive={dot === 'alive'}
								class:behind={dot === 'behind'}
								class:dead={dot === 'dead'}
							></span>
							<span class="wname">{w.name}</span>
							<span class="ver">{w.version}</span>
						</div>
						<div class="wmeta">
							<div class="wmeta-row">
								<span class="k">Status</span>
								<span
									class="v"
									class:alive={dot === 'alive'}
									class:behind={dot === 'behind'}
									class:dead={dot === 'dead'}>{statusLabel(w)}</span
								>
							</div>
							<div class="wmeta-row">
								<span class="k">Last seen</span><span class="v">{w.ageS}s ago</span>
							</div>
							{#each Object.entries(w.detail) as [k, v] (k)}
								<div class="wmeta-row"><span class="k">{k}</span><span class="v">{v}</span></div>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>

	<!-- Tables -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Tables</h4>
				<span class="src">status/tables · row counts &amp; freshness</span>
			</div>
		</div>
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

	<!-- Env (read-only, redacted) -->
	<div class="blk">
		<div class="blk-head"><div class="lhs"><h4>Environment</h4></div></div>
		<div class="src" style="font-size:11px;color:var(--km-text-dim);margin:-6px 0 12px;">
			status/config · class 1 · read-only
		</div>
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

	<div class="notice">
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
