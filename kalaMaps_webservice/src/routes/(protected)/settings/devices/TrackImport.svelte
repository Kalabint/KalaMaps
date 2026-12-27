<!--
  Import tracks from files (admin): choose or drop them, see what is in them, name the
  device they become, upload. The files are read in a worker (utils/trackImport).
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { IMPORT_BATCH, type ImportRow, type SkipReason } from '$lib/shared/trackImport';
	import type { Summary } from '$lib/utils/trackImport/assemble';
	import type { FromWorker, ToWorker } from '$lib/utils/trackImport/import.worker';
	import { importMapLink } from '$lib/utils/trackImport/mapLink';
	import { phoneNameError } from '$lib/shared/phoneFields';
	import { errorOf } from '../connections/phoneSetup';

	let { onimported, onclose }: { onimported: () => void; onclose: () => void } = $props();

	let stage = $state<'choose' | 'reading' | 'preview' | 'importing' | 'stopped' | 'done'>('choose');
	let summary = $state.raw<Summary | null>(null);
	let name = $state('');
	let error = $state('');
	let readShare = $state(0);
	let readName = $state('');
	let sent = $state(0);
	let dragging = $state(false);
	let link = $state('');

	let worker: Worker | null = null;
	/** The batch being waited for: a late answer to a stopped upload is for another one. */
	let wanted: { from: number; take: (rows: ImportRow[]) => void } | null = null;
	/** Counts uploads: a stopped or left one sees that it is not the current one. */
	let run = 0;

	function reset() {
		run++;
		worker?.terminate();
		worker = null;
		summary = null;
		error = '';
		stage = 'choose';
	}
	onDestroy(reset);

	const ask = (m: ToWorker) => worker?.postMessage(m);

	function read(files: File[]) {
		if (!files.length) return;
		reset();
		stage = 'reading';
		readShare = 0;
		worker = new Worker(new URL('$lib/utils/trackImport/import.worker.ts', import.meta.url), {
			type: 'module'
		});
		worker.onmessage = (e: MessageEvent<FromWorker>) => {
			const m = e.data;
			if (m.type === 'reading') {
				readName = m.name;
				readShare = m.total ? m.done / m.total : 0;
			} else if (m.type === 'summary') {
				summary = m.summary;
				name ||= files[0].name.replace(/\.[^.]*$/, '').slice(0, 64);
				stage = 'preview';
			} else if (m.type === 'batch') {
				if (wanted?.from === m.from) wanted.take(m.rows);
			} else {
				reset();
				error = m.message;
			}
		};
		worker.onerror = () => {
			reset();
			error = 'The files could not be read.';
		};
		ask({ type: 'read', files });
	}

	const nextBatch = (from: number) =>
		new Promise<ImportRow[]>((take) => {
			wanted = { from, take };
			ask({ type: 'batch', from });
		});

	async function post(path: string, body: unknown) {
		const res = await fetch(path, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		if (!res.ok) throw new Error(await errorOf(res));
		return res.json();
	}

	async function upload() {
		const s = summary;
		if (!s) return;
		const bad = phoneNameError(name.trim());
		if (bad) {
			error = bad;
			return;
		}
		const mine = ++run;
		stage = 'importing';
		error = '';
		sent = 0;
		try {
			const device = await post('/api/devices/import', { name: name.trim(), key: s.key });
			const path = `/api/devices/import/${device.deviceId}`;
			for (let from = 0; from < s.points; from += IMPORT_BATCH) {
				const rows = await nextBatch(from);
				if (mine !== run) return;
				await post(path, { key: s.key, fixes: rows });
				// stopped or restarted while the batch was on its way
				if (mine !== run) return;
				sent = Math.min(s.points, from + IMPORT_BATCH);
			}
			await post(`${path}/finish`, { key: s.key });
			link = importMapLink({ serverId: device.serverId, deviceId: device.deviceId }, s, {
				width: window.innerWidth,
				height: window.innerHeight
			});
			stage = 'done';
		} catch (e) {
			if (mine !== run) return;
			error = e instanceof Error ? e.message : String(e);
			stage = 'stopped';
		}
		onimported();
	}

	function stop() {
		run++;
		stage = 'stopped';
		onimported();
	}

	function drop(e: DragEvent) {
		e.preventDefault();
		dragging = false;
		read([...(e.dataTransfer?.files ?? [])]);
	}

	function pick(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		read([...(input.files ?? [])]);
		input.value = '';
	}

	const count = (n: number) => n.toLocaleString('en-GB');
	const dayFmt = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
	const when = (ms: number | null) => (ms === null ? '' : dayFmt.format(ms));
	const km = (v: number) => `${v.toLocaleString('en-GB', { maximumFractionDigits: 1 })} km`;

	const REASONS: Record<SkipReason, string> = {
		noTime: 'without a time',
		place: 'without a valid place',
		zero: 'at 0, 0 (no GPS fix)',
		time: 'dated before 1990 or in the future',
		duplicate: 'there twice',
		sameTime: 'at the same instant as another'
	};
	const skippedText = (skipped: Summary['files'][number]['skipped']) =>
		(Object.entries(skipped) as [SkipReason, number][])
			.map(([why, n]) => `${count(n)} ${REASONS[why]}`)
			.join(', ');
</script>

<div class="imp">
	<div class="imp-head">
		<h4>Import tracks</h4>
		<button
			type="button"
			class="imp-close"
			aria-label="Close the import"
			disabled={stage === 'importing'}
			onclick={onclose}><span class="material-icons">close</span></button
		>
	</div>

	{#if error}
		<div class="notice warn" role="alert">
			<span class="material-icons">error_outline</span><span>{error}</span>
		</div>
	{/if}

	{#if stage === 'choose'}
		<label
			class="imp-drop"
			class:dragging
			ondragover={(e) => {
				e.preventDefault();
				dragging = true;
			}}
			ondragleave={() => (dragging = false)}
			ondrop={drop}
		>
			<span class="material-icons">upload_file</span>
			<strong>Choose files</strong>
			<span>or drop them here: GPX, KalaMaps CSV, GeoJSON, Google Timeline</span>
			<input type="file" multiple onchange={pick} />
		</label>
		<p class="imp-note">The tracks become a new device. Existing devices are not changed.</p>
	{:else if stage === 'reading'}
		<p class="imp-line">Reading {readName}</p>
		<progress max="1" value={readShare}></progress>
		<div class="imp-actions">
			<button type="button" class="btn btn-ghost" onclick={reset}>Cancel</button>
		</div>
	{:else if summary}
		<ul class="imp-files">
			{#each summary.files as f, i (i)}
				<li class:bad={f.error}>
					<div class="imp-file"><strong>{f.name}</strong><span>{f.format ?? ''}</span></div>
					{#if f.error}
						<div class="imp-error">{f.error}</div>
					{:else}
						<div>{count(f.points)} points{f.points ? `, ${km(f.km)}` : ''}</div>
						{#if f.points}<div>{when(f.first)} to {when(f.last)}</div>{/if}
						{#if Object.keys(f.skipped).length}
							<div class="imp-skip">Skipped: {skippedText(f.skipped)}</div>
						{/if}
					{/if}
				</li>
			{/each}
		</ul>

		{#if stage === 'preview'}
			{#if summary.points}
				<p class="imp-line">
					<strong>{count(summary.points)} points, {km(summary.km)}</strong>
					{#if summary.derived}
						· speed worked out from the positions for {count(summary.derived)}
					{/if}
				</p>
				<form
					onsubmit={(e) => {
						e.preventDefault();
						void upload();
					}}
				>
					<label class="imp-name"
						><span>Device name</span><input bind:value={name} maxlength="64" /></label
					>
					<div class="imp-actions">
						<button type="submit" class="btn btn-accent">Import</button>
						<button type="button" class="btn btn-ghost" onclick={reset}>Other files</button>
					</div>
				</form>
			{:else}
				<p class="imp-line">Nothing to import.</p>
				<div class="imp-actions">
					<button type="button" class="btn btn-ghost" onclick={reset}>Other files</button>
				</div>
			{/if}
		{:else if stage === 'importing'}
			<p class="imp-line" role="status">
				Importing: {count(sent)} of {count(summary.points)} points
			</p>
			<progress max={summary.points} value={sent}></progress>
			<div class="imp-actions">
				<button type="button" class="btn btn-ghost" onclick={stop}>Stop</button>
			</div>
		{:else if stage === 'stopped'}
			<p class="imp-line">
				Stopped after {count(sent)} of {count(summary.points)} points. Continue here or with the same
				files later, or delete the device in the list.
			</p>
			<div class="imp-actions">
				<button type="button" class="btn btn-accent" onclick={upload}>Continue</button>
				<button type="button" class="btn btn-ghost" onclick={reset}>Other files</button>
			</div>
		{:else}
			<p class="imp-line" role="status">
				Imported {count(summary.points)} points into “{name.trim()}”. The tracks appear on the map
				as KalaMaps processes them; the list shows the progress.
			</p>
			<div class="imp-actions">
				<a class="btn btn-accent" href={link}>Show on map</a>
				<button type="button" class="btn btn-ghost" onclick={reset}>Import more</button>
			</div>
		{/if}
	{/if}
</div>

<style>
	.imp {
		margin-bottom: 1.25rem;
		padding: 0.875rem;
		border: 1px solid var(--km-border);
		border-radius: 0.375rem;
		background: var(--km-surface);
		font-size: 0.8125rem;
		color: var(--km-text);
	}
	.imp-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 0.625rem;
	}
	.imp-head h4 {
		margin: 0;
		font-size: 0.875rem;
		color: var(--km-text-strong);
	}
	.imp-close {
		width: auto;
		min-height: 0;
		margin: 0;
		padding: 0.25rem;
		border: 0;
		background: transparent;
		color: var(--km-text-muted);
		cursor: pointer;
		line-height: 0;
	}
	.imp-close:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.imp-drop {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.35rem;
		padding: 1.5rem 0.75rem;
		border: 2px dashed var(--km-border);
		border-radius: 0.375rem;
		text-align: center;
		color: var(--km-text-muted);
		cursor: pointer;
	}
	.imp-drop strong {
		color: var(--km-text-strong);
	}
	.imp-drop.dragging,
	.imp-drop:hover,
	.imp-drop:focus-within {
		border-color: var(--km-accent);
	}
	/* kept focusable: the label's box is what shows */
	.imp-drop input {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
	}
	.imp-note {
		margin: 0.5rem 0 0;
		color: var(--km-text-muted);
	}
	.imp-files {
		max-height: 16rem;
		overflow-y: auto;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.imp-files li {
		padding: 0.5rem 0;
		border-bottom: 1px solid var(--km-divider);
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.imp-file {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
		color: var(--km-text-strong);
	}
	.imp-file span {
		flex-shrink: 0;
		color: var(--km-text-muted);
	}
	.imp-skip {
		color: var(--km-text-muted);
	}
	.imp-error {
		color: var(--km-warn-text);
	}
	.imp-line {
		margin: 0.625rem 0;
		line-height: 1.5;
	}
	.imp progress {
		width: 100%;
		accent-color: var(--km-accent);
	}
	.imp-name {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		max-width: 22rem;
	}
	.imp-name input {
		padding: 0.5rem 0.625rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		font-size: 1rem;
	}
	.imp-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	.imp-actions .btn {
		width: auto;
		margin: 0;
		text-decoration: none;
	}
</style>
