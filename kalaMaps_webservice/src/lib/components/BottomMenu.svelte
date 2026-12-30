<script context="module" lang="ts">
	// A link in the popup leads to another page, whose layout may mount its own bar:
	// that bar gives the focus back to its Account button.
	let refocusAccount = false;
</script>

<script lang="ts">
	import { page } from '$app/stores';
	import { afterNavigate, goto } from '$app/navigation';
	import { createEventDispatcher } from 'svelte';
	import { fade } from 'svelte/transition';
	import { insightsMenuRequest } from '$lib/components/insights/tools';
	import { settingsMenuRequest } from '$lib/stores/ui';
	import { ownPages } from '$lib/settingsNav';
	import ThemeSwitch from '$lib/components/ThemeSwitch.svelte';
	import type { Theme } from '$lib/userPrefs';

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
	let themeError = '';
	let menuEl: HTMLElement | undefined;
	let barEl: HTMLElement | undefined;

	$: user = $page.data.user;
	$: userName = String(user?.name || user?.username || '');
	$: links = user ? ownPages({ isAdmin: user.isAdmin }) : [];
	$: if (!accountMenuOpen) themeError = '';

	const accountButton = () => barEl?.querySelector<HTMLElement>('[data-account]');

	function closeAccount() {
		accountMenuOpen = false;
		accountButton()?.focus({ preventScroll: true });
	}

	function onPointerDown(e: PointerEvent) {
		if (!accountMenuOpen) return;
		const t = e.target as Node;
		// The Account button toggles by itself.
		if (menuEl?.contains(t) || accountButton()?.contains(t)) return;
		accountMenuOpen = false;
		// The press may move the focus to what was pressed: only a focus that would
		// be lost goes back to Account.
		requestAnimationFrame(() => {
			const f = document.activeElement;
			if (!f || f === document.body || menuEl?.contains(f)) {
				accountButton()?.focus({ preventScroll: true });
			}
		});
	}

	function onKeyDown(e: KeyboardEvent) {
		if (!accountMenuOpen || e.key !== 'Escape') return;
		e.preventDefault();
		closeAccount();
	}

	function onLinkClick(e: MouseEvent) {
		// A modified click opens another tab and this page stays.
		refocusAccount = !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);
		closeAccount();
	}

	onMount(() => {
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	});

	// After SvelteKit's own focus reset.
	afterNavigate(() => {
		if (!refocusAccount) return;
		const button = accountButton();
		button?.focus({ preventScroll: true });
		// A bar that is hidden takes no focus: the flag stays for the visible one.
		if (document.activeElement === button) refocusAccount = false;
	});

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
			if (accountMenuOpen) closeAccount();
			else accountMenuOpen = true;
			return;
		}
		// Already inside a statistics tool: navigating to /statistics would just
		// redirect back here — open the tool selection instead.
		if (item.id === 'statistics' && currentPath.startsWith('/statistics')) {
			insightsMenuRequest.update((n) => n + 1);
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

<svelte:window on:keydown={onKeyDown} />

<div class="bottom-menu" class:anchored bind:this={barEl}>
	<div class="menu-items">
		{#each menuItems as item (item.id)}
			<button
				class="menu-item"
				class:active={item.path && currentPath.startsWith(item.path)}
				on:click={() => handleAction(item)}
				aria-label={item.label}
				aria-expanded={item.id === 'account' ? accountMenuOpen : undefined}
				data-account={item.id === 'account' ? '' : undefined}
			>
				<span class="material-icons">{item.icon}</span>
				<span class="label">{item.label}</span>
			</button>
		{/each}
	</div>

	<!-- Account Menu Dropdown -->
	{#if accountMenuOpen}
		<div class="account-menu" class:mobile={isMobileView} bind:this={menuEl} transition:fade>
			{#if user}
				<div class="account-who" title="Signed in as {user.username}">
					<span class="account-initial" aria-hidden="true">
						{Array.from(userName)[0]?.toUpperCase()}
					</span>
					<span class="account-names">
						<span class="account-name">{userName}</span>
						{#if user.name && user.name !== user.username}
							<span class="account-username">{user.username}</span>
						{/if}
					</span>
				</div>
				<div class="account-theme">
					<span class="material-icons" aria-hidden="true">contrast</span>
					<ThemeSwitch
						wide
						value={user.prefs.theme as Theme}
						onresult={(message) => (themeError = message)}
					/>
				</div>
				{#if themeError}<div class="account-error" role="alert">{themeError}</div>{/if}
				<div class="account-links">
					{#each links as link (link.href)}
						<a class="account-menu-item" href={link.href} on:click={onLinkClick}>
							<span class="material-icons" aria-hidden="true">{link.icon}</span>
							{link.label}
						</a>
					{/each}
				</div>
			{/if}
			<button type="button" class="account-menu-item logout" on:click={handleLogout}>
				<span class="material-icons" aria-hidden="true">logout</span>
				Log out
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
		/* A 280px rail has a border: not a pixel past its left edge. */
		width: min(264px, calc(100% - 16px));
		max-height: calc(100dvh - 64px);
		overflow-y: auto;
		background-color: var(--km-surface);
		border-radius: 4px;
		box-shadow: 0 2px 10px var(--km-shadow-20);
		z-index: 1000;
	}

	.account-who {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 16px;
		border-bottom: 1px solid var(--km-border);
		cursor: default;
	}

	.account-initial {
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		border-radius: 50%;
		background: var(--km-surface-raised);
		color: var(--km-text-strong);
		display: grid;
		place-items: center;
		font-weight: 600;
	}

	.account-names {
		display: flex;
		flex-direction: column;
		min-width: 0;
		line-height: 1.25;
	}

	.account-name,
	.account-username {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.account-name {
		color: var(--km-text-strong);
		font-size: 15px;
		font-weight: 600;
	}

	.account-username {
		color: var(--km-text-muted);
		font-size: 12px;
	}

	.account-menu.mobile {
		bottom: 60px;
		right: 16px;
	}

	.account-theme {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--km-border);
	}

	.account-error {
		padding: 8px 16px;
		font-size: 12px;
		color: var(--km-warn-soft);
	}

	.account-links {
		border-bottom: 1px solid var(--km-border);
	}

	.account-menu-item {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		height: 44px;
		box-sizing: border-box;
		padding: 0 16px;
		background: none;
		border: none;
		font-family: inherit;
		font-size: 15px;
		text-align: left;
		text-decoration: none;
		color: var(--km-text-strong);
		cursor: pointer;
		white-space: nowrap;
		transition: background-color 0.2s;
	}

	.account-menu-item:hover {
		background-color: var(--km-tint-10);
	}

	.account-menu .material-icons {
		font-size: 20px;
		color: var(--km-text-muted);
	}
</style>
