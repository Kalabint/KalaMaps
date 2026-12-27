<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { createEventDispatcher } from 'svelte';
	import { fade } from 'svelte/transition';
	import { statsMenuRequest } from '$lib/components/stats/tools';
	import { settingsMenuRequest } from '$lib/stores/ui';

	export let anchored = false; // When true: stays in normal flow (no position:fixed/absolute)

	const dispatch = createEventDispatcher();

	// --- Responsive helper ---
	let isMobileView = false;
	import { onMount } from 'svelte';
	onMount(() => {
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => (isMobileView = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	// --- Account dropdown state & actions ---
	let accountMenuOpen = false;
	async function handleLogout() {
		try {
			await fetch('/auth/logout', { method: 'POST' });
		} catch (e) {
			console.error('Logout error:', e);
		} finally {
			goto('/');
		}
	}

	// Menu items with Material Icons class names
	const menuItems = [
		{ id: 'map', label: 'Map', icon: 'map', path: '/map' },
		{ id: 'replay', label: 'Replay', icon: 'play_circle', path: '/trip-replay' },
		{ id: 'statistics', label: 'Statistics', icon: 'bar_chart', path: '/statistics' },
		{ id: 'settings', label: 'Settings', icon: 'settings', path: '/settings' },
		{ id: 'account', label: 'Account', icon: 'person', action: 'toggleAccount' }
	];

	// Get current route
	$: currentPath = $page.url.pathname;

	// Handle menu item click
	function handleAction(item: (typeof menuItems)[0]) {
		// Special handling for account icon to toggle popup
		if (item.id === 'account') {
			accountMenuOpen = !accountMenuOpen;
			return;
		}
		// Already inside a statistics tool: navigating to /statistics would just
		// redirect back here — open the tool selection instead.
		if (item.id === 'statistics' && currentPath.startsWith('/statistics')) {
			statsMenuRequest.update((n) => n + 1);
			return;
		}
		// Same for settings: the page list instead of a redirect to the first page.
		if (item.id === 'settings' && currentPath.startsWith('/settings')) {
			settingsMenuRequest.update((n) => n + 1);
			return;
		}
		if (item.action) {
			dispatch(item.action);
		} else if (item.path) {
			goto(item.path);
		}
	}
</script>

<div class="bottom-menu" class:anchored>
	<div class="menu-items">
		{#each menuItems as item (item.id)}
			<button
				class="menu-item"
				class:active={item.path && currentPath.startsWith(item.path)}
				on:click={() => handleAction(item)}
				aria-label={item.label}
			>
				<span class="material-icons">{item.icon}</span>
				<span class="label">{item.label}</span>
			</button>
		{/each}
	</div>

	<!-- Account Menu Dropdown -->
	{#if accountMenuOpen}
		<div class="account-menu" class:mobile={isMobileView} transition:fade>
			{#if $page.data.user}
				<div class="account-who" title="Signed in as {$page.data.user.username}">
					<span class="account-name">{$page.data.user.name || $page.data.user.username}</span>
					{#if $page.data.user.name && $page.data.user.name !== $page.data.user.username}
						<span class="account-username">{$page.data.user.username}</span>
					{/if}
				</div>
			{/if}
			<button
				type="button"
				class="account-menu-item"
				on:click|preventDefault={() => goto('/settings')}
			>
				<span>Settings</span>
			</button>
			<button type="button" class="account-menu-item logout" on:click|preventDefault={handleLogout}>
				<span>Logout</span>
			</button>
		</div>
	{/if}
</div>

<style>
	.bottom-menu {
		background-color: var(--km-surface-sunk);
		border-top: 1px solid var(--km-divider-soft);
		z-index: 100;
		height: 56px;
		display: flex;
		justify-content: center;
		width: 100%;
		box-sizing: border-box;
	}

	/* When anchored in a flex column, must be non-static so z-index takes effect */
	.bottom-menu.anchored {
		position: relative;
	}

	/* Phone, not anchored in a flex column. By the media query, so it holds from the
	   first paint. */
	@media (max-width: 1023px) {
		.bottom-menu:not(.anchored) {
			position: fixed;
			bottom: 0;
			left: 0;
			right: 0;
		}
	}

	/* Desktop styles — only when not anchored */
	@media (min-width: 1024px) {
		.bottom-menu:not(.anchored) {
			position: absolute;
			bottom: 0;
			left: 0;
			right: 0;
		}

		.account-menu:not(.mobile) {
			bottom: 56px;
			top: auto !important;
		}
	}

	.menu-items {
		display: flex;
		width: 100%;
		height: 100%;
		padding: 0 8px;
	}

	.menu-item {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-decoration: none;
		min-width: 0;
		background: none;
		border: none;
		cursor: pointer;
		padding: 0;
		color: var(--km-text-muted);
		font-family: inherit;
	}

	.menu-item.active {
		color: var(--km-text-strong);
		font-weight: 500;
	}

	.menu-item .material-icons {
		font-size: 24px;
		margin-bottom: 2px;
	}

	.menu-item .label {
		font-size: 12px;
		line-height: 1.2;
		text-align: center;
	}

	.account-menu {
		position: absolute;
		bottom: 56px;
		right: 16px;
		/* The app's default menu width (app.css); a long username may still grow it. */
		min-width: var(--km-menu-width);
		background-color: var(--km-surface);
		border-radius: 4px;
		box-shadow: 0 2px 10px var(--km-shadow-20);
		overflow: hidden;
		z-index: 1000;
	}

	.account-who {
		display: flex;
		flex-direction: column;
		padding: 10px 24px 8px;
		border-bottom: 1px solid var(--km-border);
		cursor: default;
	}

	.account-name {
		color: var(--km-text-strong);
		font-weight: 600;
		white-space: nowrap;
	}

	.account-username {
		color: var(--km-text-muted);
		font-size: 12px;
		white-space: nowrap;
	}

	.account-menu.mobile {
		bottom: 60px;
		right: 16px;
	}

	.account-menu-item {
		padding: 12px 24px;
		color: var(--km-text-strong);
		cursor: pointer;
		white-space: nowrap;
		transition: background-color 0.2s;
	}

	.account-menu-item:hover {
		background-color: var(--km-tint-10);
	}

	.account-menu-item.logout {
		color: var(--km-danger);
		border-top: 1px solid var(--km-border);
	}
</style>
