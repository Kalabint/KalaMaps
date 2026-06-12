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

	// Group the legacy pg_cron rows by what they maintain: the 9 *_pruner LOD
	// jobs vs the refresh_* h3-stats jobs. Unknown names fall through to Other.
	const CRON_ORDER = ['pruner', 'stats', 'other'];
	const CRON_LABEL: Record<string, string> = { pruner: 'Pruner', stats: 'Stats', other: 'Other' };
	function cronCategory(jobname: string): string {
		if (jobname.endsWith('_pruner')) return 'pruner';
		if (jobname.startsWith('refresh')) return 'stats';
		return 'other';
	}
	$: cronGrouped = (() => {
		const m = new Map<string, typeof data.cron>();
		for (const c of data.cron) {
			const cat = cronCategory(c.jobname);
			const list = m.get(cat);
			if (list) list.push(c);
			else m.set(cat, [c]);
		}
		const known = CRON_ORDER.filter((c) => m.has(c));
		const extra = [...m.keys()].filter((c) => !CRON_ORDER.includes(c)).sort();
		return [...known, ...extra].map((cat) => ({
			cat,
			label: CRON_LABEL[cat] ?? cat,
			rows: m.get(cat) ?? []
		}));
	})();
</script>

<svelte:head>
	<title>KalaMaps - System</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>System</h3>
		<span class="admin-chip"><span class="material-icons">lock</span>Admin</span>
	</div>
	<p class="ch-sub">
		The webservice's own runtime setting plus read-only observation of the workers. Replaces the
		manual psql health checks — a worker is marked dead when now − last_seen exceeds 3× its tick
		interval.
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<!-- Webservice setting -->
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
					<div class="wcard" class:dead={!w.alive}>
						<div class="wcard-top">
							<span class="sdot" class:alive={w.alive} class:dead={!w.alive}></span>
							<span class="wname">{w.name}</span>
							<span class="ver">{w.version}</span>
						</div>
						<div class="wmeta">
							<div class="wmeta-row">
								<span class="k">Status</span>
								<span class="v" class:alive={w.alive} class:dead={!w.alive}
									>{w.alive ? 'alive' : 'dead'}</span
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

	<div class="twocol">
		<!-- Cron (legacy pg_cron, read-only) -->
		<div class="blk">
			<div class="blk-head"><div class="lhs"><h4>Cron</h4></div></div>
			<div class="src" style="font-size:11px;color:var(--km-text-dim);margin:-6px 0 12px;">
				cron.job · legacy pg_cron set · retires with rollout step 6
			</div>
			<table class="dtable">
				<thead>
					<tr
						><th>Job</th><th>Schedule</th><th style="width:64px">Active</th><th style="width:104px"
							>Last run</th
						></tr
					>
				</thead>
				<tbody>
					{#if data.cron.length === 0}
						<tr><td colspan="4" style="color:var(--km-text-dim)">no pg_cron jobs visible</td></tr>
					{/if}
					{#each cronGrouped as g (g.cat)}
						<tr class="cron-cat">
							<td colspan="4">{g.label} <span class="cron-cat-count">{g.rows.length}</span></td>
						</tr>
						{#each g.rows as c (c.jobname)}
							<tr>
								<td class="mono" style="font-size:12px">{c.jobname}</td>
								<td class="mono" style="font-size:11.5px">{c.schedule}</td>
								<td>
									<span class="activepill" class:on={c.active} class:off={!c.active}>
										<span class="dot"></span>{c.active ? 'on' : 'off'}
									</span>
								</td>
								<td>
									{#if c.lastStatus}
										<span
											class="freshpill"
											class:ok={c.lastStatus === 'succeeded'}
											class:stale={c.lastStatus !== 'succeeded'}
										>
											{c.lastStatus === 'succeeded' ? 'ok' : c.lastStatus}{c.lastDurationS !== null
												? ` · ${c.lastDurationS}s`
												: ''}
										</span>
									{:else}
										<span style="color:var(--km-text-dim)">—</span>
									{/if}
								</td>
							</tr>
						{/each}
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
	.cron-cat td {
		padding-top: 14px;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--km-text-muted);
		border-bottom: 1px solid var(--km-border);
	}
	.cron-cat:first-child td {
		padding-top: 4px;
	}
	.cron-cat-count {
		font-weight: 400;
		color: var(--km-text-dim);
	}
</style>
