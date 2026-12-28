<!--
  Import tracks from files (admin): choose or drop them, say which device each belongs to,
  upload. The loader checks every file (FileList) and loads it when told to.
-->
<script lang="ts">
	import MultiSelect, { type Item } from '$lib/components/MultiSelect.svelte';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { phoneNameError } from '$lib/shared/phoneFields';
	import type { KmDevicePolicy } from '$lib/server/devices';
	import { postJson, uploadFile } from '$lib/utils/trackImport/upload';
	import { size, type Way } from '$lib/utils/trackImport/card';
	import FileCard from './FileCard.svelte';
	import FileList from './FileList.svelte';

	let {
		devices,
		serverNames,
		preset = null,
		onchange,
		onclose
	}: {
		devices: KmDevicePolicy[];
		serverNames: Record<string, string>;
		/** Opened on a device: it is chosen, and the list shows its files. */
		preset?: string | null;
		onchange: () => void;
		onclose: () => void;
	} = $props();

	const NEW = 'new';
	const FORMATS = ['GPX', 'GeoJSON', 'Google Timeline'];
	const items: Item[] = $derived([
		{ id: NEW, label: 'New device' },
		...devices.map((d) => {
			const key = deviceRefKey({ serverId: d.serverId, deviceId: d.id });
			const server = serverNames[d.serverId];
			return {
				id: key,
				label: d.name,
				hint: [d.uniqueId ?? `#${d.id}`, server].filter(Boolean).join(' · '),
				off: d.coverage !== 'all',
				tag: d.coverage === 'disabled' ? 'off' : 'keeps a limited history'
			};
		})
	]);

	interface Chosen {
		key: number;
		file: File;
		device: string;
	}
	let chosen = $state.raw<Chosen[]>([]);
	// the panel is remade for another preset
	// svelte-ignore state_referenced_locally
	let target = $state(preset ?? NEW);
	let newName = $state('');
	let error = $state('');
	let notes = $state<string[]>([]);
	let sending = $state<{ name: string; share: number } | null>(null);
	let dragging = $state(false);
	let list = $state<ReturnType<typeof FileList>>();
	let seq = 0;

	const needsName = $derived(chosen.some((c) => c.device === NEW));

	/** A chosen file's way: the first is the one being sent. */
	const wayOf = (i: number): Way =>
		!sending
			? { at: 0, state: 'next', note: 'Not sent yet' }
			: i
				? { at: 0, state: 'next', note: 'Waiting' }
				: { at: 0, state: 'run', note: `${Math.round(sending.share * 100)} %` };

	const deviceName = (id: string) =>
		id === NEW ? newName.trim() || 'a new device' : (items.find((d) => d.id === id)?.label ?? id);

	function add(files: File[]) {
		if (!files.length) return;
		error = '';
		notes = [];
		newName ||= files[0].name.replace(/\.[^.]*$/, '').slice(0, 64);
		chosen = [...chosen, ...files.map((file) => ({ key: seq++, file, device: target }))];
	}

	/** One choice for all files; each can be changed after. */
	function all(device: string) {
		target = device;
		chosen = chosen.map((c) => ({ ...c, device }));
	}

	const one = (key: number, device: string) =>
		(chosen = chosen.map((c) => (c.key === key ? { ...c, device } : c)));

	async function upload() {
		const bad = needsName ? phoneNameError(newName.trim()) : null;
		if (bad) {
			error = bad;
			return;
		}
		error = '';
		notes = [];
		let made: { serverId: string; deviceId: number } | null = null;
		try {
			while (chosen.length) {
				const { file, device } = chosen[0];
				sending = { name: file.name, share: 0 };
				let to = parseDeviceRefKey(device);
				if (!to) {
					made ??= (await postJson('/api/devices/import', { name: newName.trim() })) as {
						serverId: string;
						deviceId: number;
					};
					to = made;
				}
				const sent = await uploadFile(
					file,
					{ serverId: to.serverId, deviceId: to.deviceId },
					(share) => (sending = { name: file.name, share })
				);
				if (sent.duplicate) notes.push(`${file.name}: this device has the file already.`);
				chosen = chosen.slice(1);
				void list?.refresh();
			}
		} catch (e) {
			error = `${sending?.name}: ${e instanceof Error ? e.message : String(e)}`;
		}
		sending = null;
		void list?.refresh();
		onchange();
	}

	function drop(e: DragEvent) {
		e.preventDefault();
		dragging = false;
		add([...(e.dataTransfer?.files ?? [])]);
	}

	function pick(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		add([...(input.files ?? [])]);
		input.value = '';
	}
</script>

<div class="imp">
	<div class="blk-head">
		<div class="lhs"><h4>Import tracks</h4></div>
		<button
			type="button"
			class="imp-close"
			aria-label="Close the import"
			disabled={!!sending}
			onclick={onclose}><span class="material-icons">close</span></button
		>
	</div>

	{#if error}
		<div class="notice warn" role="alert">
			<span class="material-icons">error_outline</span><span>{error}</span>
		</div>
	{/if}
	{#each notes as note, i (i)}
		<p class="imp-line">{note}</p>
	{/each}

	<div class="imp-top">
		<div class="imp-to">
			<span>These tracks belong to</span>
			{#key target}
				<MultiSelect
					single
					{items}
					selected={[target]}
					noun="device"
					filterPlaceholder="Search devices"
					on:change={(e) => all(String(e.detail[0]))}
				/>
			{/key}
		</div>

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
			<span><strong>Choose files</strong> <span class="imp-wide">or drop them here</span></span>
			<span class="imp-tags">
				{#each FORMATS as f (f)}<span>{f}</span>{/each}
			</span>
			<input type="file" multiple disabled={!!sending} onchange={pick} />
		</label>
	</div>

	{#if chosen.length}
		<ul class="imp-chosen">
			{#each chosen as c, i (c.key)}
				<FileCard name={c.file.name} meta={size(c.file.size)} way={wayOf(i)}>
					{#snippet sub()}
						{#if chosen.length > 1}
							<div class="imp-one">
								for
								{#key c.device}
									<MultiSelect
										single
										{items}
										selected={[c.device]}
										noun="device"
										filterPlaceholder="Search devices"
										disabled={!!sending}
										on:change={(e) => one(c.key, String(e.detail[0]))}
									/>
								{/key}
							</div>
						{:else}
							for {deviceName(c.device)}
						{/if}
					{/snippet}
				</FileCard>
			{/each}
		</ul>
		{#if needsName}
			<label class="imp-name"
				><span>Name of the new device</span><input bind:value={newName} maxlength="64" /></label
			>
		{/if}
		{#if !sending}
			<div class="imp-actions">
				<button type="button" class="btn btn-accent" onclick={upload}>Upload</button>
				<button type="button" class="btn btn-ghost" onclick={() => (chosen = [])}>Clear</button>
			</div>
		{/if}
	{/if}

	<FileList bind:this={list} only={preset} {serverNames} {onchange} />
</div>

<style>
	.imp {
		margin-bottom: 1.5rem;
		font-size: 0.8125rem;
		color: var(--km-text);
	}
	.imp .blk-head {
		align-items: center;
		flex-wrap: nowrap;
		margin-bottom: 0.625rem;
		padding-bottom: 0;
	}
	.imp-close {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		margin: 0 -10px 0 0;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--km-text-muted);
		cursor: pointer;
	}
	.imp-close:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.imp-top {
		display: grid;
		grid-template-columns: minmax(0, 18rem) minmax(0, 1fr);
		gap: 0.75rem;
		align-items: end;
	}
	.imp-to {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.imp-drop {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.625rem;
		min-height: 44px;
		box-sizing: border-box;
		padding: 0.5rem 0.75rem;
		border: 1px dashed var(--km-border-strong);
		border-radius: var(--km-r-md);
		background: var(--km-surface);
		color: var(--km-text-muted);
		cursor: pointer;
	}
	.imp-drop strong {
		color: var(--km-text-strong);
	}
	.imp-drop > .material-icons {
		font-size: 20px;
		color: var(--km-accent);
	}
	.imp-drop.dragging,
	.imp-drop:hover,
	.imp-drop:focus-within {
		border-color: var(--km-accent);
	}
	.imp-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-left: auto;
	}
	.imp-tags span {
		padding: 1px 7px;
		border: 1px solid var(--km-border);
		border-radius: 9px;
		font-size: 0.6875rem;
	}
	.imp :global(.dms .field) {
		min-height: 44px;
		box-sizing: border-box;
	}
	/* kept focusable: the label's box is what shows */
	.imp-drop input {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
	}
	.imp-chosen {
		display: flex;
		flex-direction: column;
		gap: 0.625rem;
		margin: 0.625rem 0 0;
		padding: 0;
		list-style: none;
	}
	.imp-one {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.25rem;
	}
	.imp-line {
		margin: 0.625rem 0;
		line-height: 1.5;
	}
	.imp-name {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		max-width: 22rem;
		margin-top: 0.625rem;
	}
	.imp-name input {
		min-height: 44px;
		box-sizing: border-box;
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
		min-height: 44px;
		margin: 0;
	}
	@media (max-width: 1023px) {
		.imp-top {
			grid-template-columns: minmax(0, 1fr);
		}
		.imp-wide {
			display: none;
		}
		.imp-tags {
			flex-basis: 100%;
			margin-left: 0;
		}
	}
</style>
