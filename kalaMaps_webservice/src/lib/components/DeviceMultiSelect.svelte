<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import MultiSelect, { type Item } from './MultiSelect.svelte';

	// The device picker: the shared menu (MultiSelect) with devices as its items. The
	// selection still travels as `deviceIds` hidden inputs, and `change` still carries
	// the chosen ids as numbers.
	const dispatch = createEventDispatcher<{ change: number[] }>();

	export let devices: { id: number; name: string; disabled: boolean }[] = [];
	export let selected: number[] = [];
	export let name = 'deviceIds';
	export let disabled = false; // admins hold every device, so the picker goes inert
	// What the empty field says: on a job, no device chosen means all of them.
	export let placeholder = 'No devices — click to add';

	$: items = devices.map(
		(d): Item => ({ id: d.id, label: d.name, hint: `#${d.id}`, off: d.disabled, tag: 'disabled' })
	);
	// A grant for a device Traccar no longer lists still shows, by number.
	const fallback = (id: string | number): Item => ({ id, label: `#${id}`, hint: `#${id}` });
</script>

<MultiSelect
	{items}
	{selected}
	{name}
	{disabled}
	{placeholder}
	{fallback}
	noun="device"
	filterPlaceholder="Filter by name or #id"
	on:change={(e) => dispatch('change', e.detail.map(Number))}
/>
