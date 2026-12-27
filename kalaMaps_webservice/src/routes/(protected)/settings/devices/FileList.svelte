<!--
  The import files and where each stands: what the loader found in it, then load it, take
  its positions out again, get the file back. Asks again while the loader is at one.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { askConfirm } from '$lib/confirm/store';
	import { deviceRefKey } from '$lib/deviceRef';
	import { WORKING, type FileAction, type ImportFile, type Seam } from '$lib/shared/trackImport';
	import { importMapLink } from '$lib/utils/trackImport/mapLink';
	import { postJson } from '$lib/utils/trackImport/upload';

	let {
		only = null,
		serverNames,
		onchange
	}: {
		/** A device (deviceRefKey): its files only. */
		only?: string | null;
		serverNames: Record<string, string>;
		onchange: () => void;
	} = $props();

	let files = $state.raw<ImportFile[]>([]);
	let error = $state('');
	let timer: ReturnType<typeof setTimeout> | undefined;
	let gone = false;

	const keyOf = (f: ImportFile) => deviceRefKey({ serverId: f.serverId, deviceId: f.deviceId });
	const shown = $derived(only ? files.filter((f) => keyOf(f) === only) : files);
	const checked = $derived(shown.filter((f) => f.status === 'checked'));

	export async function refresh() {
		clearTimeout(timer);
		try {
			const res = await fetch('/api/devices/import/files');
			if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
			const next: ImportFile[] = (await res.json()).files;
			// the device list shows what a load or a take out changed
			const before = new Map(files.map((f) => [f.id, f.status]));
			const settled = next.some(
				(f) =>
					['loaded', 'removed'].includes(f.status) &&
					before.has(f.id) &&
					before.get(f.id) !== f.status
			);
			files = next;
			if (settled) onchange();
		} catch (e) {
			error = `The list could not be read: ${e instanceof Error ? e.message : e}`;
		}
		if (!gone && files.some((f) => WORKING.includes(f.status))) timer = setTimeout(refresh, 3000);
	}
	onMount(() => void refresh());
	onDestroy(() => {
		gone = true;
		clearTimeout(timer);
	});

	async function run(f: ImportFile, action: FileAction) {
		error = '';
		try {
			await postJson(`/api/devices/import/files/${f.id}`, { action });
		} catch (e) {
			error = `${f.name}: ${e instanceof Error ? e.message : e}`;
		}
		await refresh();
	}

	async function takeOut(f: ImportFile) {
		const ok = await askConfirm({
			title: `Take “${f.name}” out of “${f.deviceName}”?`,
			body: 'The positions this file added are removed. The file stays in the list and can be imported again.',
			confirm: 'Take out',
			danger: true
		});
		if (ok) await run(f, 'remove');
	}

	async function importAll() {
		for (const f of [...checked]) await run(f, 'go');
	}

	const count = (n: number) => n.toLocaleString('en-GB');
	const counted = (n: number, what: string) => `${count(n)} ${what}${n === 1 ? '' : 's'}`;
	const dayFmt = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
	const when = (ms: number | null | undefined) => (ms == null ? '' : dayFmt.format(ms));
	const km = (v: number) => `${v.toLocaleString('en-GB', { maximumFractionDigits: 1 })} km`;
	const size = (b: number) =>
		b < 1e6 ? `${Math.max(1, Math.round(b / 1000))} kB` : `${(b / 1e6).toFixed(1)} MB`;
	const span = (s: number) =>
		s < 120
			? `${Math.round(s)} s`
			: s < 7200
				? `${Math.round(s / 60)} min`
				: `${Math.round(s / 3600)} h`;
	const seamText = (s: Seam) =>
		`At ${when(s.ms)} the file and the device are ${km(s.meters / 1000)} apart within ${span(s.seconds)} (${count(Math.round(s.kmh))} km/h).`;

	const REASONS: Record<string, string> = {
		noTime: 'without a time',
		place: 'without a valid place',
		zero: 'at 0, 0 (no GPS fix)',
		time: 'dated before 1990 or in the future',
		duplicate: 'there twice',
		sameTime: 'at the same instant as another'
	};
	const skippedText = (skipped: Record<string, number>) =>
		Object.entries(skipped)
			.map(([why, n]) => `${count(n)} ${REASONS[why] ?? why}`)
			.join(', ');

	const STATE: Record<ImportFile['status'], string> = {
		uploading: 'Uploading',
		stored: 'Waiting to be checked',
		checking: 'Being checked',
		checked: 'Checked, not imported yet',
		go: 'Waiting to be imported',
		loading: 'Being imported',
		loaded: 'Imported',
		remove: 'Waiting to be taken out',
		removing: 'Being taken out',
		removed: 'Taken out',
		failed: 'Not imported'
	};

	const mapLink = (f: ImportFile) =>
		importMapLink({ serverId: f.serverId, deviceId: f.deviceId }, f.content, {
			width: window.innerWidth,
			height: window.innerHeight
		});
</script>

{#if error}
	<div class="notice warn" role="alert">
		<span class="material-icons">error_outline</span><span>{error}</span>
	</div>
{/if}

{#if shown.length}
	<div class="fl-head">
		<h4>Files</h4>
		{#if checked.length > 1}
			<button type="button" class="btn btn-accent" onclick={importAll}
				>Import all {checked.length} checked</button
			>
		{/if}
	</div>
	<ul class="fl">
		{#each shown as f (f.id)}
			{@const c = f.content}
			<li data-status={f.status}>
				<div class="fl-title">
					<strong>{f.name}</strong>
					<span>{c.format ?? f.kind ?? ''} · {size(f.size)}</span>
				</div>
				<div class="fl-sub">
					{f.deviceName}{serverNames[f.serverId] ? ` · ${serverNames[f.serverId]}` : ''} · uploaded
					{when(f.createdAt)}{f.uploadedBy ? ` by ${f.uploadedBy}` : ''}
				</div>
				<div class="fl-state" role="status">
					{STATE[f.status]}{WORKING.includes(f.status) && f.progress
						? `: ${counted(f.progress, 'point')}`
						: ''}
				</div>
				{#if f.error}<div class="fl-warn">{f.error}</div>{/if}
				{#if c.points !== undefined}
					<div>
						{counted(c.points, 'point')}{c.tracks ? `, ${counted(c.tracks, 'track')}` : ''}{c.points
							? `, ${km(c.km ?? 0)}`
							: ''}
					</div>
					{#if c.points}<div>{when(c.first)} to {when(c.last)}</div>{/if}
					{#if c.added !== undefined}
						<div>
							{count(c.added)} new, {count(c.present ?? 0)} already there{c.archived
								? `, ${count(c.archived)} left out: of that time only the archive is kept`
								: ''}
						</div>
					{/if}
					{#if c.skipped && Object.keys(c.skipped).length}
						<div class="fl-sub">Skipped: {skippedText(c.skipped)}</div>
					{/if}
					{#if c.jumps && c.fastest}
						<div class="fl-warn">
							{seamText(c.fastest)}
							{c.jumps > 1 ? `${count(c.jumps)} such places.` : ''} Is this the right device?
						</div>
					{:else if c.farthest && c.farthest.meters > 500}
						<div class="fl-sub">{seamText(c.farthest)}</div>
					{/if}
				{/if}
				<div class="fl-actions">
					{#if f.status === 'checked' || f.status === 'removed'}
						<button type="button" class="btn btn-accent" onclick={() => run(f, 'go')}
							>{f.status === 'removed' ? 'Import again' : 'Import'}</button
						>
					{/if}
					{#if f.status === 'failed'}
						<button type="button" class="btn btn-ghost" onclick={() => run(f, 'retry')}
							>Check again</button
						>
					{/if}
					{#if f.loaded && (f.status === 'loaded' || f.status === 'failed')}
						<button type="button" class="btn btn-ghost" onclick={() => takeOut(f)}>Take out</button>
					{/if}
					{#if f.status === 'loaded'}
						<a class="btn btn-ghost" href={mapLink(f)}>Show on map</a>
					{/if}
					<a class="btn btn-ghost" href={`/api/devices/import/files/${f.id}/original`} download
						>Download</a
					>
					{#if f.status === 'removed' || (!f.loaded && ['stored', 'checked', 'failed'].includes(f.status))}
						<button type="button" class="btn btn-ghost" onclick={() => run(f, 'discard')}
							>Remove from list</button
						>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.fl-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-top: 1rem;
	}
	.fl-head h4 {
		margin: 0;
		font-size: 0.875rem;
		color: var(--km-text-strong);
	}
	.fl {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.fl li {
		padding: 0.625rem 0;
		border-bottom: 1px solid var(--km-divider);
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.fl-title {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
		color: var(--km-text-strong);
	}
	.fl-title span {
		flex-shrink: 0;
		color: var(--km-text-muted);
	}
	.fl-sub {
		color: var(--km-text-muted);
	}
	.fl-state {
		color: var(--km-text-strong);
	}
	.fl-warn {
		color: var(--km-warn-text);
	}
	.fl-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.btn {
		width: auto;
		margin: 0;
		text-decoration: none;
	}
</style>
