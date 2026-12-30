<script lang="ts">
	import '../app.css';
	// The icon font ships with the app; the page asks no third party for it.
	import 'material-icons/iconfont/filled.css';
	import { browser } from '$app/environment';
	import { afterNavigate, preloadData } from '$app/navigation';
	import { page } from '$app/stores';
	import { applyMapLook, applyTheme } from '$lib/theme';
	import { USER_PREFS_DEFAULTS, type Theme } from '$lib/userPrefs';
	import { forgetRetries } from '$lib/utils/reconnect';
	import { setDriveRules } from '$lib/shared/trips';

	afterNavigate(({ type }) => {
		if ($page.error) return;
		forgetRetries();
		// The error page's module has to be here before the connection goes. SvelteKit
		// fetches it when it preloads a page; the current page's data is not asked again.
		if (type === 'enter') void preloadData(location.href).catch(() => {});
	});

	// app.html's mode is written once per full load; client-side navigations (password
	// login, logout) and a saved preference reach the page through its data.
	let theme: Theme;
	$: theme = $page.data.user?.prefs.theme ?? USER_PREFS_DEFAULTS.theme;
	// An error page's data may lack the user the server knew: its mode stays as it is.
	$: if (browser && !$page.error) applyTheme(theme);
	// The signed-in pages and the share page bring the rules in their data.
	$: if ($page.data.driveRules) setDriveRules($page.data.driveRules);
	$: mapLook = $page.data.user?.prefs.mapLook ?? USER_PREFS_DEFAULTS.mapLook;
	$: if (browser && !$page.error) applyMapLook(mapLook);
</script>

<div class="min-h-dvh bg-[color:var(--km-page-under)]">
	<main>
		<slot />
	</main>
</div>

<style>
	:global(body) {
		margin: 0;
		padding: 0;
	}
</style>
