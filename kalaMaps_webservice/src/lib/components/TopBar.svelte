<script lang="ts">
  import { createEventDispatcher, onMount } from 'svelte';
  
  const dispatch = createEventDispatcher();
  
  let isMobileView = false;
  
  onMount(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const update = () => isMobileView = mq.matches;
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  });
</script>

<div class="top-bar" class:mobile={isMobileView}>
  <button class="icon-button left" aria-label="Toggle devices" on:click={() => dispatch('toggleDevices')}>
    <span class="material-icons">map</span>
  </button>

  <div class="search-container">
    <input class="search-input" type="text" placeholder="Search Devices" />
  </div>

  <button class="icon-button right" aria-label="Toggle dates" on:click={() => dispatch('toggleDates')}>
    <span class="material-icons">schedule</span>
  </button>
</div>

<style>
  .top-bar {
    display: flex;
    align-items: center;
    height: 56px;
    width: 100%;
    background-color: #2a2a2a;
    color: #eee;
    padding: 0 16px;
    box-sizing: border-box;
    gap: 8px;
  }

  .search-container {
    flex: 1;
    min-width: 0;
  }

  .search-input {
    width: 100%;
    height: 36px;
    padding: 0 12px;
    border: 1px solid #444;
    border-radius: 4px;
    background-color: #3a3a3a;
    color: #fff;
    font-size: 14px;
    box-sizing: border-box;
  }

  .search-input:focus {
    outline: none;
    border-color: #666;
    background-color: #444;
  }

  .icon-button {
    background: none;
    border: none;
    color: #eee;
    padding: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .icon-button .material-icons {
    font-size: 24px;
  }

  /* Mobile styles */
  .top-bar.mobile {
    padding: 0 4px;
  }

  .top-bar.mobile .search-input {
    height: 36px;
  }
</style>
