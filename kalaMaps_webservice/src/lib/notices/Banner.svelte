<script lang="ts">
	import { activeNotice, type AppNotice } from './store';

	/** Hidden by a double-click until it is raised again (a raise is a new object). */
	let hidden: AppNotice | null = null;
</script>

{#if $activeNotice && $activeNotice !== hidden}
	<div
		class="notice-banner {$activeNotice.severity}"
		role="alert"
		title="Double-click to hide"
		on:dblclick={() => (hidden = $activeNotice)}
	>
		<span class="message">{$activeNotice.message}</span>
		{#if $activeNotice.action}
			<a class="action" href={$activeNotice.action.href} data-sveltekit-reload>
				{$activeNotice.action.label}
			</a>
		{/if}
	</div>
{/if}

<style>
	/* Bottom-centered pill so it never overlaps the top menu bars — but clear of the
	   BottomMenu (height 56px, fixed to the bottom on mobile), which it used to cover:
	   the notice sat over the Replay/Statistics/Settings labels exactly when something
	   had gone wrong and the user most wanted to navigate. */
	.notice-banner {
		position: fixed;
		bottom: calc(56px + 16px + env(safe-area-inset-bottom, 0px));
		left: 50%;
		transform: translateX(-50%);
		z-index: 10000;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 14px;
		padding: 8px 18px;
		border-radius: 6px;
		box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
		max-width: calc(100vw - 32px);
		box-sizing: border-box;
		font-size: 14px;
		color: #fff;
	}

	.blocking {
		background-color: #8f1d1d;
	}

	.degraded {
		background-color: #8a5a0a;
	}

	.local {
		background-color: #444;
	}

	.action {
		color: #fff;
		font-weight: 600;
		text-decoration: none;
		border: 1px solid rgba(255, 255, 255, 0.7);
		border-radius: 4px;
		padding: 3px 12px;
		white-space: nowrap;
	}

	.action:hover {
		background-color: rgba(255, 255, 255, 0.15);
	}
</style>
