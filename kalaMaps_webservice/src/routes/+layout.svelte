<script lang="ts">
	import '../app.css';
	// The icon font ships with the app; the page asks no third party for it.
	import 'material-icons/iconfont/filled.css';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { applyTheme } from '$lib/theme';
	import { USER_PREFS_DEFAULTS, type Theme } from '$lib/userPrefs';

	// app.html's mode is written once per full load; client-side navigations (password
	// login, logout) and a saved preference reach the page through its data.
	let theme: Theme;
	$: theme = $page.data.user?.prefs.theme ?? USER_PREFS_DEFAULTS.theme;
	// An error page's data may lack the user the server knew: its mode stays as it is.
	$: if (browser && !$page.error) applyTheme(theme);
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
