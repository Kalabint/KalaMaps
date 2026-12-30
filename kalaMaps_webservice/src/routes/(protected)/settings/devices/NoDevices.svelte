<!-- A settings device list without any device: how one gets in. -->
<script lang="ts">
	import DemoData from '$lib/components/DemoData.svelte';

	export let isAdmin: boolean;
	export let onchange: () => void = () => {};
</script>

<div class="no-devices">
	<p>
		No devices yet.
		{#if isAdmin}
			<a href="/settings/connections?guide=1">Connect Traccar</a>, run Sync under
			<a href="/settings/connections">Connections</a>, or
			<a href="/settings/connections?guide=phone">add a phone</a>.
		{:else}
			An administrator has to connect Traccar or add a phone.
		{/if}
	</p>
	<DemoData kind="offer" {onchange} />
</div>

<style>
	.no-devices {
		padding: 1.25rem 1rem;
		text-align: center;
		color: var(--km-text-2);
	}
</style>
