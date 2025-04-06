<script lang="ts">
  import { page } from '$app/state';
</script>

<div class="min-h-screen bg-gray-100">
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