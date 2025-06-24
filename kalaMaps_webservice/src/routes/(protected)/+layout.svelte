<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
  import { isMobileSidebarOpen } from '$lib/stores/ui';

  /** @type {import('./$types').LayoutData} */
  export let data;

  onMount(() => {
    openTRCWebSocket();
  });

  async function handleLogout() {
    try {
      const response = await fetch('/auth/logout', {
        method: 'POST',
        credentials: 'include'
      });
      
      if (response.ok) {
        await goto('/login');
      }
    } catch (error) {
      console.error('Logout failed:', error);
    }
  }
</script>

<div class="app-layout" class:panel-is-open={$isMobileSidebarOpen}>
  <slot />
</div>

<style>
  .app-layout {
    height: 100vh;
    width: 100vw;
    position: relative;
    overflow: hidden; /* Prevents scrollbars from the layout itself */
  }

  :global(body) {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
    background-color: #333;
    color: #eee;
  }
</style>