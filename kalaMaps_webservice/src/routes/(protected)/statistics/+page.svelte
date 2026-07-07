<script lang="ts">
	import BottomMenu from '$lib/components/BottomMenu.svelte';

	// Mirror of StatsTabs — new tools register in both.
	const tools = [
		{
			href: '/statistics/heatmap',
			icon: 'blur_on',
			name: 'Speed heatmap',
			desc: 'Where the fleet drives and how fast — h3 cells with speed, occupancy and accel/brake shares.'
		},
		{
			href: '/statistics/travel-time',
			icon: 'water_drop',
			name: 'Travel time',
			desc: 'Floodfill isochrone from a map point, costed by the speeds actually observed per cell.'
		}
	];
</script>

<svelte:head>
	<title>KalaMaps - Statistics</title>
</svelte:head>

<div class="hub-shell">
	<main class="hub-content">
		<h3>Statistics</h3>
		<div class="tool-grid">
			{#each tools as t (t.href)}
				<a class="tool-card" href={t.href}>
					<span class="material-icons">{t.icon}</span>
					<span class="name">{t.name}</span>
					<span class="desc">{t.desc}</span>
				</a>
			{/each}
		</div>
	</main>
	<BottomMenu anchored />
</div>

<style>
	.hub-shell {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background-color: #1e1e1e;
	}

	.hub-content {
		flex: 1;
		overflow-y: auto;
		padding: 24px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		box-sizing: border-box;
	}

	h3 {
		margin: 0 0 16px;
		color: #eee;
		font-size: 20px;
		font-weight: 600;
	}

	.tool-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: 16px;
	}

	.tool-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 20px;
		background-color: #2a2a2a;
		border: 1px solid #333;
		border-radius: 6px;
		text-decoration: none;
		transition: border-color 0.15s;
	}

	.tool-card:hover {
		border-color: #3b82f6;
	}

	.tool-card .material-icons {
		font-size: 32px;
		color: #3b82f6;
	}

	.tool-card .name {
		color: #eee;
		font-size: 16px;
		font-weight: 600;
	}

	.tool-card .desc {
		color: #9e9e9e;
		font-size: 13px;
		line-height: 1.4;
	}
</style>
