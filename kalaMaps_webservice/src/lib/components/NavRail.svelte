<!--
  The navigation rail of the design system kit (nav-rail.css): a head with the
  map exit, the title and the icons-only toggle, then grouped items. Statistics
  and settings use it; a menu sheet uses the list alone (head false).
-->
<script lang="ts" module>
	export const RAIL_W = 280;
	export const RAIL_MINI_W = 56;

	export interface NavRailItem {
		href: string;
		label: string;
		/** material-icons ligature; without one the item shows `dot`. */
		icon?: string;
		dot?: 'alive' | 'behind' | 'dead' | 'unknown';
		/** Count beside the label; a mark on the item while collapsed. 0 shows nothing. */
		badge?: number;
		/** Tooltip; the label when unset. */
		title?: string;
	}

	export interface NavRailGroup {
		label?: string;
		/** material-icons ligature for the group label. */
		icon?: string;
		items: NavRailItem[];
	}
</script>

<script lang="ts">
	import '$lib/styles/nav-rail.css';

	let {
		title,
		groups,
		active,
		mini = false,
		head = true,
		onToggle = undefined,
		onnavigate = undefined
	}: {
		title: string;
		groups: NavRailGroup[];
		active: (href: string) => boolean;
		/** Icons only; the head keeps just the expand button. */
		mini?: boolean;
		head?: boolean;
		onToggle?: () => void;
		/** Called when an item is clicked. */
		onnavigate?: () => void;
	} = $props();
</script>

{#if head}
	<div class="sb-head">
		{#if !mini}
			<a class="ibtn" href="/map" title="Back to map"><span class="material-icons">map</span></a>
			<span class="title">{title}</span>
		{/if}
		{#if onToggle}
			<button
				class="ibtn"
				title={mini ? 'Show the menu' : 'Hide the menu'}
				aria-label={mini ? 'Show the menu' : 'Hide the menu'}
				onclick={onToggle}
			>
				<!-- menu / menu_open: the navigation drawer's icon; chevrons belong to the panel handle. -->
				<span class="material-icons">{mini ? 'menu' : 'menu_open'}</span>
			</button>
		{/if}
	</div>
{/if}
<nav class="sb-list rail" class:mini>
	{#each groups as group, i (group.label ?? i)}
		<div class="sb-group">
			{#if group.label && !mini}
				<div class="sb-grouplabel">
					{#if group.icon}<span class="material-icons">{group.icon}</span>{/if}{group.label}
				</div>
			{/if}
			{#each group.items as item (item.href)}
				<a
					class="nav-item"
					class:active={active(item.href)}
					href={item.href}
					title={item.title ?? item.label}
					onclick={() => onnavigate?.()}
				>
					{#if item.icon}
						<span class="material-icons">{item.icon}</span>
					{:else}
						<span class="navdot"><span class="sdot {item.dot ?? 'unknown'}"></span></span>
					{/if}
					{#if !mini}<span class="label">{item.label}</span>{/if}
					{#if item.badge}
						<span class="badge dead" class:mark={mini}>{mini ? '' : item.badge}</span>
					{/if}
				</a>
			{/each}
		</div>
	{/each}
</nav>

<style>
	.rail {
		flex: 0 0 auto;
		border-bottom: 1px solid var(--km-divider);
	}
	.rail.mini {
		padding: 8px 6px;
	}
	.nav-item {
		position: relative;
	}
	.badge.mark {
		position: absolute;
		top: 6px;
		right: 6px;
		width: 8px;
		height: 8px;
		padding: 0;
		border-radius: 50%;
		background: var(--km-danger);
	}
</style>
