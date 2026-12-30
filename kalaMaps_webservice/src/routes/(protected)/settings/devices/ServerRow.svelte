<!-- The heading of one server's devices, a row of the device table. -->
<script lang="ts">
	export let serverId: string;
	export let name: string | undefined = undefined;
	export let count: number;
	export let colspan = 1;
	/** The id beside a name, for who reads internal names; a server without one shows it anyway. */
	export let withId = false;
</script>

<tr class="server-row">
	<td {colspan}>
		<span class="material-icons">hub</span>
		{#if name}<span class="server-name">{name}</span>{/if}
		{#if !name || withId}<code class="server-id" class:internal={!!name}>{serverId}</code>{/if}
		<span class="server-count">{count}</span>
	</td>
</tr>

<style>
	.server-row td {
		padding: 0.5rem 12px 0.3rem;
		font-size: 0.78rem;
		font-weight: 600;
		color: var(--km-text-muted);
		border-bottom: 1px solid var(--km-border);
	}
	.server-row .material-icons {
		font-size: 0.95rem;
		vertical-align: -2px;
		margin-right: 0.3rem;
		opacity: 0.7;
	}
	.server-name {
		font-weight: 600;
		margin-right: 0.4rem;
	}
	.server-id {
		font-family: monospace;
		font-weight: 400;
		font-size: 0.72rem;
		opacity: 0.6;
	}
	.server-count {
		margin-left: 0.4rem;
		padding: 0 0.4rem;
		border-radius: 999px;
		background: var(--km-surface-raised);
		font-weight: 500;
	}
</style>
