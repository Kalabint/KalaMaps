<script>
  import { deviceData, followDevice } from "../../store.js";
  import { derived, get } from 'svelte/store';
  import Paper, { Content } from '@smui/paper';
  import Select, { Option } from '@smui/select';
  import Icon from '@smui/select/icon';
  

  // Directly derive devicesArray from deviceData without depending on followDevice
  const devicesArray = derived(deviceData, $deviceData =>
    Object.values($deviceData).map(device => ({
      label: `${device.name} (ID${device.deviceId})`,
      id: device.deviceId
    })).sort((a, b) => a.id - b.id)
  );

  // Include a "Don't Follow" option with id: 0, and ensure it's handled correctly
  const deviceList = derived(devicesArray, $devicesArray => 
    [{ label: "Don't Follow", id: 0 }, ...$devicesArray]
  );

  let selectedDeviceId = get(followDevice) === null ? 0 : get(followDevice);

  // Ensure followDevice is correctly updated, handling the "Don't Follow" case
  $: if (Number(selectedDeviceId) !== get(followDevice)) {
    followDevice.set(selectedDeviceId === 0 ? null : Number(selectedDeviceId));
  }
</script>


<div>
  <Paper variant="unelevated">
    <Content>
      Select a device to follow:
    </Content>
  </Paper>
</div>
<div class="columns margins" style="width: fit-content;">
  <div>
    <Select bind:value={selectedDeviceId} label="" style="min-width: 300px;">
      <Icon class="material-icons" slot="leadingIcon">location_on</Icon>
      {#each $deviceList as {label, id}}
        <Option value={id}>{label}</Option>
      {/each}
    </Select>    
    <pre class="status">Selected: {selectedDeviceId}</pre>
  </div>
</div>
