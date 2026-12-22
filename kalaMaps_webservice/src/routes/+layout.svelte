<script>
	import '../app.css';
	// The icon font ships with the app; the page asks no third party for it.
	import 'material-icons/iconfont/filled.css';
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
