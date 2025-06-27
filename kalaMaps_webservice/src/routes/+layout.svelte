<script lang="ts">
  import { page } from '$app/state';
  import RouteCleanup from '$lib/components/RouteCleanup.svelte';
</script>

<div class="min-h-screen bg-gray-100">
  <main>
    <RouteCleanup />
    <slot />
  </main>
</div>

<style>
  :global(body) {
    margin: 0;
    padding: 0;
  }
</style>