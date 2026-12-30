<!--
  A device's details (lib/shared/deviceFields.ts) as settings rows, saved as a field is
  left. Without canEdit the same rows without fields, empty ones left out. Takes its
  looks from settings.css of the host page.
-->
<script lang="ts">
	import { DEVICE_FIELDS, type DeviceFieldKey, type DeviceValues } from '$lib/shared/deviceFields';
	import { apiFetch } from '$lib/utils/settingsPage';
	import { CATEGORY_ICONS } from '$lib/utils/deviceLooks';

	let {
		serverId,
		deviceId,
		values,
		edited = [],
		synced,
		canEdit
	}: {
		serverId: string;
		deviceId: number;
		/** The device's row of the list will do. */
		values: DeviceValues;
		/** Fields changed here, which the sync leaves alone. */
		edited?: DeviceFieldKey[];
		/** The device has a sync to give a field back to (source 'traccar'). */
		synced: boolean;
		canEdit: boolean;
	} = $props();

	type Field = (typeof DEVICE_FIELDS)[number];

	let failed = $state<Partial<Record<DeviceFieldKey, string>>>({});

	const rows = $derived(DEVICE_FIELDS.filter((f) => canEdit || values[f.key]));
	const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace(/([A-Z])/g, ' $1');
	/** The known ones, and the device's own where Traccar has another. */
	const categories = $derived([
		...new Set([...Object.keys(CATEGORY_ICONS), ...(values.category ? [values.category] : [])])
	]);

	/** The message of a refused or lost change; '' when it is stored. */
	async function send(change: Record<string, unknown>): Promise<string> {
		try {
			const r = await apiFetch('PATCH', `/api/devices/${deviceId}/details`, {
				serverId,
				...change
			});
			return r.message;
		} catch {
			return 'Could not reach the server.';
		}
	}

	async function leave(field: Field, input: HTMLInputElement) {
		const held = values[field.key] ?? '';
		if (input.value.trim() === held) {
			input.value = held;
			return;
		}
		failed[field.key] = await send({ [field.key]: input.value });
		if (failed[field.key]) input.value = held;
	}

	async function giveBack(field: Field) {
		failed[field.key] = await send({ reset: [field.key] });
	}
</script>

<div class="details">
	{#each rows as field (field.key)}
		{@const id = `device-${field.key}`}
		<div class="set-row">
			<div class="set-info">
				<label class="keyline" for={canEdit ? id : undefined}>
					<span class="kkey">{field.label}</span>
				</label>
			</div>
			<div class="set-ctl">
				{#if !canEdit}
					<span class="value">
						{field.kind === 'category' ? sentence(values[field.key]!) : values[field.key]}
					</span>
				{:else if field.kind === 'category'}
					<select
						{id}
						class="km-select"
						value={values[field.key] ?? ''}
						onchange={(e) => leave(field, e.currentTarget as unknown as HTMLInputElement)}
					>
						<option value="">None</option>
						{#each categories as c (c)}<option value={c}>{sentence(c)}</option>{/each}
					</select>
				{:else if field.kind === 'multiline'}
					<textarea
						{id}
						class="field"
						rows="3"
						maxlength={field.max}
						value={values[field.key] ?? ''}
						onblur={(e) => leave(field, e.currentTarget as unknown as HTMLInputElement)}
					></textarea>
				{:else}
					<input
						{id}
						class="field"
						type={field.key === 'phone' ? 'tel' : 'text'}
						maxlength={field.max}
						value={values[field.key] ?? ''}
						onblur={(e) => leave(field, e.currentTarget)}
						onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
					/>
				{/if}
				{#if failed[field.key]}
					<div class="error" role="alert">{failed[field.key]}</div>
				{/if}
				{#if canEdit && synced && edited.includes(field.key)}
					<div class="state">
						<button type="button" class="revert" onclick={() => giveBack(field)}>
							Filled in by the sync again
						</button>
					</div>
				{/if}
			</div>
		</div>
	{/each}
</div>

<style>
	.details label {
		margin: 0;
	}
	.field,
	.details .km-select {
		width: 100%;
		box-sizing: border-box;
	}
	.field {
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 8px 10px;
		color: var(--km-text-strong);
		font: inherit;
		font-size: 13px;
		resize: vertical;
	}
	.field:focus {
		border-color: var(--km-accent);
		outline: none;
	}
	.value {
		font-size: 13px;
		color: var(--km-text-strong);
		text-align: right;
		overflow-wrap: anywhere;
		white-space: pre-line;
		min-width: 0;
		max-width: 100%;
	}
	.error {
		font-size: 12px;
		color: var(--km-danger);
	}
	@media (max-width: 1023px) {
		.value {
			text-align: left;
		}
		/* 16 px: a phone browser zooms into a smaller field. */
		.field,
		.details .km-select {
			font-size: 16px;
		}
	}
</style>
