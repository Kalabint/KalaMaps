<!--
  The device picker of Pulse, Review and Drives: arrows to step, a menu per server
  with the newest position first, and the star that makes a device the main one.
-->
<script lang="ts">
	import { deviceGroups, type PickerDevice } from '$lib/utils/deviceGroups';
	import { ago, apiFetch } from '$lib/utils/settingsPage';

	let {
		devices,
		selected,
		onpick,
		mainDevice = $bindable(null)
	}: {
		devices: readonly PickerDevice[];
		selected: string | null;
		onpick: (key: string) => void;
		mainDevice?: string | null;
	} = $props();

	/** Per server, the most recently active device first. */
	const groups = $derived(deviceGroups(devices, (a, b) => (b.lastFixMs ?? 0) - (a.lastFixMs ?? 0)));
	/** The select's options in display order, for the arrows. */
	const order = $derived(groups.flatMap((g) => g.devices.map((d) => d.key)));
	const at = $derived(selected ? order.indexOf(selected) : -1);

	const age = (d: PickerDevice) =>
		d.lastFixMs === null ? 'no fix' : ago(new Date(d.lastFixMs).toISOString());
	// The widest an age gets. The menu is sized by these, not by the ages of the
	// moment, so the closed control keeps its width while they change.
	const WIDEST_AGES = ['00m ago', '000d ago'];

	async function toggleMain() {
		const next = mainDevice === selected ? null : selected;
		try {
			// Reloads the page data too, so the next page sees the same main device.
			const { ok } = await apiFetch('PUT', '/api/user/prefs', { mainDevice: next });
			if (ok) mainDevice = next;
		} catch {
			/* not saved: the star stays as it is */
		}
	}
</script>

{#snippet options(ages: ((d: PickerDevice) => string)[])}
	<option value="" disabled>Select a device</option>
	{#each groups as g (g.label)}
		<optgroup label={g.label}>
			{#each g.devices as d (d.key)}
				{#each ages as text, i (i)}
					<option value={d.key}>{d.key === mainDevice ? '★ ' : ''}{d.name} · {text(d)}</option>
				{/each}
			{/each}
		</optgroup>
	{/each}
{/snippet}

<div class="device-picker">
	<div class="seg step">
		<button
			type="button"
			aria-label="Previous device"
			title="Previous device"
			disabled={at < 1}
			onclick={() => onpick(order[at - 1])}><span class="material-icons">chevron_left</span></button
		>
	</div>
	<div class="menu">
		<select
			class="km-select"
			value={selected ?? ''}
			onchange={(e) => onpick(e.currentTarget.value)}
			aria-label="Device"
		>
			{@render options([age])}
		</select>
		<select class="km-select sizer" aria-hidden="true" tabindex="-1" disabled>
			{@render options(WIDEST_AGES.map((a) => () => a))}
		</select>
	</div>
	<div class="seg step">
		<button
			type="button"
			aria-label="Next device"
			title="Next device"
			disabled={at < 0 || at >= order.length - 1}
			onclick={() => onpick(order[at + 1])}
			><span class="material-icons">chevron_right</span></button
		>
	</div>
	{#if selected}
		<button
			type="button"
			class="star"
			class:on={mainDevice === selected}
			title={mainDevice === selected
				? 'Main device: statistics open on it. Click to unset.'
				: 'Make this your main device: statistics open on it'}
			onclick={toggleMain}
		>
			<span class="material-icons">{mainDevice === selected ? 'star' : 'star_border'}</span>
		</button>
	{/if}
</div>

<style>
	.device-picker {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	/* The menu and its sizer share one cell, which is as wide as the wider one. */
	.menu {
		display: grid;
	}
	/* The look and the default width come from .km-select (app.css). Device names
	   run long, so this one keeps a cap on how wide the control may grow. */
	select {
		grid-area: 1 / 1;
		justify-self: stretch;
		max-width: 60vw;
	}
	.sizer {
		visibility: hidden;
	}
	@media (max-width: 600px) {
		.menu {
			flex: 1;
			min-width: 0;
			grid-template-columns: minmax(0, 1fr);
		}
		select {
			min-width: 0;
			max-width: none;
		}
	}
	.star {
		display: flex;
		padding: 4px;
		background: none;
		border: none;
		color: var(--km-text-faint-2);
		cursor: pointer;
	}
	.star.on,
	.star:hover {
		color: var(--km-yellow);
	}
</style>
