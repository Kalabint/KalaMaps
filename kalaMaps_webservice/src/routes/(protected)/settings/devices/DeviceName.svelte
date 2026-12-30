<!-- A device row's two lines: the name, and under it what the page says of it. -->
<script lang="ts">
	export let name: string;
</script>

<div class="dev-who">
	<span class="dev-name">{name}<slot name="mark" /></span>
	<span class="dev-meta"><slot /></span>
</div>

<style>
	.dev-who {
		flex: 1;
		/* fits a 15 digit identifier */
		min-width: 7rem;
		overflow-wrap: anywhere;
	}
	.dev-name {
		display: block;
	}
	.dev-meta {
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.75rem;
		font-size: 11px;
		color: var(--km-text-muted);
	}
</style>
