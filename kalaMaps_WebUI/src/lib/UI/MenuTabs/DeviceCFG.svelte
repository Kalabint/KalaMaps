<script>
  import Paper, { Content } from '@smui/paper';
  import DeviceSelection from './DeviceCFG.DeviceSelection.svelte';
</script>


<div class="scrollable-content">
<DeviceSelection />
</div>


<style>
.scrollable-content {
  /* Dynamic calculation of max-height */
  max-height: calc(100vh - 190px - 120px); /* viewport height minus top and bottom offsets */
  overflow-y: auto; /* Enables vertical scrolling */
  
}


</style>