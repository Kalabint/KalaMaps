<script lang="ts" generics="T extends string | number">
	import { createEventDispatcher } from 'svelte';
	import { parseDeviceRefKey } from '$lib/deviceRef';
	import MultiSelect, { type Item } from './MultiSelect.svelte';

	// The device picker: the shared menu (MultiSelect) with devices as its items. The
	// selection travels as `deviceIds` hidden inputs, and `change` carries the chosen
	// ids as the owner gave them: a job's bare numbers, or a grant's reference keys.
	const dispatch = createEventDispatcher<{ change: T[] }>();

	// `number` is the device number where the id is a key; `server` tells two devices apart.
	export let devices: {
		id: T;
		name: string;
		disabled: boolean;
		number?: number;
		server?: string;
	}[] = [];
	export let selected: T[] = [];
	export let name = 'deviceIds';
	export let disabled = false; // admins hold every device, so the picker goes inert
	// What the empty field says: on a job, no device chosen means all of them.
	export let placeholder = 'No devices — click to add';

	$: items = devices.map(
		(d): Item => ({
			id: d.id,
			label: d.name,
			hint: `#${d.number ?? d.id}${d.server ? ` · ${d.server}` : ''}`,
			off: d.disabled,
			tag: 'disabled'
		})
	);
	// A grant for a device Traccar no longer lists still shows, by number.
	const fallback = (id: string | number): Item => {
		const label = `#${parseDeviceRefKey(String(id))?.deviceId ?? id}`;
		return { id, label, hint: label };
	};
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
	on:change={(e) => dispatch('change', e.detail as T[])}
/>
