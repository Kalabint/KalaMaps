<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';

	export let data;

	let errorMsg = '';

	const PILL_LABEL: Record<string, string> = {
		queued: 'Queued',
		running: 'Running',
		done: 'Done',
		failed: 'Failed',
		cancel_requested: 'Cancelling',
		cancelled: 'Cancelled'
	};

	// Group by the kind's service namespace ('<service>.<verb>'), in pipeline
	// order; unknown namespaces fall through alphabetically (forward-compat).
	const CATEGORY_LABEL: Record<string, string> = {
		loader: 'Loader',
		pruner: 'Pruner',
		fuposta: 'Fuposta',
		mobista: 'Mobista'
	};
	const CATEGORY_ORDER = ['loader', 'pruner', 'fuposta', 'mobista'];

	$: grouped = (() => {
		const m = new Map<string, typeof data.jobs>();
		for (const j of data.jobs) {
			const cat = j.kind.split('.')[0];
			const list = m.get(cat);
			if (list) list.push(j);
			else m.set(cat, [j]);
		}
		const known = CATEGORY_ORDER.filter((c) => m.has(c));
		const extra = [...m.keys()].filter((c) => !CATEGORY_ORDER.includes(c)).sort();
		return [...known, ...extra].map((cat) => ({
			cat,
			label: CATEGORY_LABEL[cat] ?? cat,
			jobs: m.get(cat) ?? []
		}));
	})();

	function ago(iso: string | null): string {
		if (!iso) return '—';
		const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
		if (s < 60) return `${s}s ago`;
		if (s < 3600) return `${Math.round(s / 60)}m ago`;
		if (s < 86400) return `${Math.round(s / 3600)}h ago`;
		return `${Math.round(s / 86400)}d ago`;
	}

	/** Running job whose worker heartbeat has gone stale. */
	function isOrphaned(job: { status: string; worker: string | null }): boolean {
		if (job.status !== 'running' || !job.worker) return false;
		const name = job.worker.split('@')[0];
		const w = data.workers.find(
			(w: { name: string }) => w.name === name || w.name.startsWith(name + '-')
		);
		return w ? !w.alive : false;
	}

	async function cancel(id: number) {
		errorMsg = '';
		const res = await fetch(`/api/jobs/${id}/cancel`, { method: 'POST' });
		if (!res.ok) {
			const e = await res.json().catch(() => null);
			errorMsg = e?.message ?? e?.error ?? `${res.status}`;
		}
		await invalidateAll();
	}

	// Live monitor: poll while the page is open
	onMount(() => {
		const t = setInterval(() => invalidateAll(), 4000);
		return () => clearInterval(t);
	});
</script>

<svelte:head>
	<title>KalaMaps - Jobs</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Jobs</h3>
		<span class="admin-chip"><span class="material-icons">lock</span>Admin</span>
	</div>
	<p class="ch-sub">
		Read-only monitor of the control-plane queue — observe progress and cancel, but queue runs from
		the relevant service's tab, not here. Workers claim queued jobs atomically; cancellation is
		cooperative — a worker stops cleanly between chunks. No auto-retry in v1.
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<div class="blk-head" style="margin-bottom:14px;">
		<div class="lhs">
			<h4>Recent jobs</h4>
			<span class="src">GET /api/jobs · grouped by service, newest first</span>
		</div>
		<span class="rhs">{data.jobs.length} shown</span>
	</div>

	{#if data.jobs.length === 0}
		<div class="notice">
			<span class="material-icons">hourglass_empty</span>
			<span>No jobs yet — queue one from a service tab under Services.</span>
		</div>
	{/if}

	{#each grouped as g (g.cat)}
		<div class="cat-head">
			<span class="cat-label">{g.label}</span>
			<span class="cat-count">{g.jobs.length}</span>
		</div>
		{#each g.jobs as job (job.id)}
			<div class="job" class:running={job.status === 'running'}>
				<div class="job-top">
					<span class="job-id">#{job.id}</span>
					<span class="job-kind">{job.kind}</span>
					<span class="job-params">{JSON.stringify(job.params)}</span>
					<span class="job-spacer"></span>
					<span class="pill pill-{job.status}">
						<span class="dot"></span>{PILL_LABEL[job.status] ?? job.status}
					</span>
					{#if job.status === 'queued' || job.status === 'running'}
						<button class="job-cancel" on:click={() => cancel(job.id)}>Cancel</button>
					{/if}
				</div>

				{#if job.status === 'running' && job.progress?.pct !== undefined}
					<div class="progress">
						<div class="progress-bar"><span style="width:{job.progress.pct}%"></span></div>
						<div class="progress-cap">
							<span>
								<span class="mono">{job.progress.pct}%</span>
								{#if job.progress.message}· {job.progress.message}{/if}
								{#if job.progress.rows}· <span class="mono">{job.progress.rows}</span> rows{/if}
							</span>
							<span>started {ago(job.startedAt)}</span>
						</div>
					</div>
				{/if}

				<div class="job-meta">
					{#if isOrphaned(job)}
						<span style="color:#e3b341"
							>Orphaned — worker heartbeat stale; re-queue is a human decision</span
						>
					{/if}
					{#if job.worker}
						<span class="worker">{job.worker}</span>
					{/if}
					{#if job.status === 'failed' && job.result?.error}
						<span class="result-err">{JSON.stringify(job.result)}</span>
					{/if}
					{#if job.status === 'done' && Object.keys(job.result).length}
						<span style="color:#7ed492">{JSON.stringify(job.result)}</span>
					{/if}
					<span>created {ago(job.createdAt)}</span>
					{#if job.finishedAt}
						<span>finished {ago(job.finishedAt)}</span>
					{/if}
				</div>
			</div>
		{/each}
	{/each}
</div>

<style>
	.cat-head {
		display: flex;
		align-items: baseline;
		gap: 8px;
		margin: 22px 0 10px;
		padding-bottom: 6px;
		border-bottom: 1px solid var(--km-border);
	}
	.cat-head:first-of-type {
		margin-top: 6px;
	}
	.cat-label {
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--km-text-muted);
	}
	.cat-count {
		font-size: 11px;
		color: var(--km-text-dim);
	}
</style>
