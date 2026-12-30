<!--
  The import files and where each stands: what the loader found in it, then load it, take
  its positions out again, get the file back. Asks again while the loader is at one. Open
  while a file waits for the user or the loader, else folded to one line.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { askConfirm } from '$lib/confirm/store';
	import { deviceRefKey } from '$lib/deviceRef';
	import { WORKING, type FileAction, type ImportFile, type Seam } from '$lib/shared/trackImport';
	import { importMapLink } from '$lib/utils/trackImport/mapLink';
	import { postJson } from '$lib/utils/trackImport/upload';
	import { count, facts, km, size, wayOf, when } from '$lib/utils/trackImport/card';
	import FileCard from './FileCard.svelte';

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
	const pending = $derived(
		shown.some((f) => ['checked', 'failed'].includes(f.status) || WORKING.includes(f.status))
	);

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

	const span = (s: number) =>
		s < 120
			? `${Math.round(s)} s`
			: s < 7200
				? `${Math.round(s / 60)} min`
				: `${Math.round(s / 3600)} h`;
	const seamText = (s: Seam) =>
		`At ${when(s.ms)} the file and the device are ${km(s.meters / 1000)} apart within ${span(s.seconds)} (${count(Math.round(s.kmh))} km/h).`;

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
	<details class="fl-box" open={!!only || pending}>
		<summary>Imported files, {shown.length}</summary>
		{#if checked.length > 1}
			<div class="fl-all fl-actions">
				<button type="button" class="btn btn-accent" onclick={importAll}
					>Import all {checked.length} checked</button
				>
			</div>
		{/if}

		<ul class="fl">
			{#each shown as f (f.id)}
				{@const c = f.content}
				{@const way = wayOf(f.status, c)}
				{@const columns = facts(c)}
				{@const server = serverNames[f.serverId]}
				<FileCard
					name={f.name}
					meta={[c.format ?? f.kind, size(f.size)].filter(Boolean).join(' · ')}
					download={`/api/devices/import/files/${f.id}/original`}
					way={WORKING.includes(f.status) && f.progress
						? { ...way, note: `${count(f.progress)} ${f.progress === 1 ? 'point' : 'points'}` }
						: way}
				>
					{#snippet sub()}
						for {f.deviceName}{server ? ` · ${server}` : ''} · {when(f.createdAt)}{f.uploadedBy
							? ` by ${f.uploadedBy}`
							: ''}
					{/snippet}
					{#if f.error}<p class="fl-warn">{f.error}</p>{/if}
					{#if columns.length}
						<div class="fl-facts">
							{#each columns as column, i (i)}
								<dl>
									{#each column as r (r.label)}
										<div>
											<dt>{r.label}</dt>
											<dd>{r.value}</dd>
										</div>
									{/each}
								</dl>
							{/each}
						</div>
					{/if}
					{#if c.jumps && c.fastest}
						<p class="fl-warn">
							{seamText(c.fastest)}
							{c.jumps > 1 ? `${count(c.jumps)} such places.` : ''} Is this the right device?
						</p>
					{:else if c.farthest && c.farthest.meters > 500}
						<p class="fl-seam">{seamText(c.farthest)}</p>
					{/if}
					<div class="fl-actions">
						{#if f.status === 'checked' || f.status === 'removed'}
							<button type="button" class="btn btn-accent" onclick={() => run(f, 'go')}
								>{f.status === 'removed' ? 'Import again' : 'Import'}</button
							>
						{/if}
						{#if f.status === 'failed'}
							<button type="button" class="btn btn-accent" onclick={() => run(f, 'retry')}
								>Check again</button
							>
						{/if}
						{#if f.status === 'loaded'}
							<a class="btn btn-ghost" href={mapLink(f)}>Show on map</a>
						{/if}
						{#if f.loaded && (f.status === 'loaded' || f.status === 'failed')}
							<button type="button" class="btn btn-ghost" onclick={() => takeOut(f)}
								>Take out</button
							>
						{/if}
						{#if f.status === 'removed' || (!f.loaded && ['stored', 'checked', 'failed'].includes(f.status))}
							<button type="button" class="btn btn-ghost" onclick={() => run(f, 'discard')}
								>Remove from list</button
							>
						{/if}
					</div>
				</FileCard>
			{/each}
		</ul>
	</details>
{/if}

<style>
	.fl-box {
		margin-bottom: 1rem;
		font-size: 0.8125rem;
		color: var(--km-text);
	}
	summary {
		padding: 0.75rem 0;
		cursor: pointer;
		color: var(--km-text-muted);
	}
	summary:hover {
		color: var(--km-text-strong);
	}
	.fl {
		display: flex;
		flex-direction: column;
		gap: 0.625rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.fl-facts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
		gap: 0.25rem 2rem;
		margin: 0.875rem 0 0;
		padding: 0.625rem 0.75rem;
		border-radius: var(--km-r-sm);
		background: var(--km-surface-sunk);
		font-size: 0.75rem;
	}
	dl {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		margin: 0;
	}
	dl div {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
	}
	dt {
		flex-shrink: 0;
		color: var(--km-text-muted);
	}
	dd {
		margin: 0;
		text-align: right;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-strong);
	}
	.fl-warn,
	.fl-seam {
		margin: 0.625rem 0 0;
		color: var(--km-warn-text);
	}
	.fl-seam {
		color: var(--km-text-muted);
	}
	.fl-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	.fl-actions:not(:has(*)) {
		display: none;
	}
	.fl-all {
		justify-content: flex-end;
		margin: 0 0 0.625rem;
	}
	.fl-actions .btn {
		width: auto;
		min-height: 44px;
		margin: 0;
		text-decoration: none;
	}
</style>
