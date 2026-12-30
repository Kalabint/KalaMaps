<!-- The head of a device's page: its icon in its colour, name, status and the way to the map. -->
<script lang="ts">
	let {
		name,
		colour,
		icon,
		status,
		mapHref,
		onmap
	}: {
		name: string;
		colour: string;
		icon: string;
		status: string;
		mapHref: string;
		onmap: () => void;
	} = $props();
</script>

<div class="ch">
	<span class="material-icons dh-icon" style:color={colour}>{icon}</span>
	<div class="dh-title">
		<h3>{name}</h3>
		<div class="ch-sub dh-status">{status}</div>
	</div>
	<a class="btn btn-ghost" href={mapHref} data-map onclick={onmap}>
		<span class="material-icons">map</span>Map
	</a>
</div>

<style>
	.dh-icon {
		font-size: 32px;
	}
	.dh-title {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.dh-status {
		margin: 0;
	}
</style>
