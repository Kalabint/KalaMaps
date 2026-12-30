<!-- The tick of the device's form: the one of the map's device list. -->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	let { checked = $bindable(false), ...rest }: HTMLInputAttributes = $props();
</script>

<input
	type="checkbox"
	class="form-checkbox h-5 w-5 shrink-0 rounded border-[color:var(--km-text-2)]"
	bind:checked={checked as boolean}
	{...rest}
/>
