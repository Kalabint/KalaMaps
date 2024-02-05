<script>
  import { slide } from 'svelte/transition';
  import { isOpen } from '../store.js'; // Adjust the path as necessary
  import Button from '@smui/button';
  import Slider from '@smui/slider';
  import MapSettings from './MapSettings.svelte'; // Adjust the path as necessary
</script>

<div class="side-menu" in:slide={{duration: 300}} out:slide={{duration: 300}} class:visible={$isOpen}>
  <p>Settings Content...</p>
  
  <!-- SMUI Buttons -->
  <Button on:click={() => alert('Button 1 clicked')}>Button 1</Button>
  <Button on:click={() => alert('Button 2 clicked')}>Button 2</Button>
  
  <!-- SMUI Slider -->
  <Slider
    min={0}
    max={100}
    value={50}
    on:change={(e) => console.log('Slider value:', e.detail.value)}
  />
  
  <button on:click={() => isOpen.set(false)}>Close</button>
  <MapSettings />
</div>

<style>
  .side-menu {
    width: 33.33vw; /* One third of the viewport width */
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    transform: translateX(-100%);
    transition: transform 0.3s ease;
    z-index: 100;
    background-color: white; /* Ensure visibility */
    padding: 1rem; /* Add some padding */
    box-sizing: border-box; /* Include padding and border in the element's width */
    display: flex;
    flex-direction: column;
    gap: 1rem; /* Add space between elements */
  }
  .visible {
    transform: translateX(0%);
  }
</style>
