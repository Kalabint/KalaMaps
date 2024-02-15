<script>
import { isAuthenticated, sessionData, deviceData, followDevice } from "../../store.js";
import { get, writable } from 'svelte/store';

// SMUI Imports
import Button from '@smui/button';
import Slider from '@smui/slider';
import TextField from '@smui/textfield';
import Select, { Option } from '@smui/select';
import Tab, { Label } from '@smui/tab';
import TabBar from '@smui/tab-bar';
import Paper, { Content } from '@smui/paper';


// Retrieve the current state of deviceData and sort by the 'id' property
const currentDeviceList = get(deviceData).sort((a, b) => a.id - b.id);
let deviceList = currentDeviceList.map(device => `${device.name} (ID${device.id})`);
deviceList.unshift("Don't Follow"); // Add the default option
let value = "Don't Follow"; // Set the default value

// Function to call when the user selects a device
function onDeviceSelect(event) {
  const selectedDevice = event.target.value;
  if (selectedDevice === "Don't Follow") {
    followDevice.set(null);
  } else {
    const deviceID = selectedDevice.match(/\d+/)[0];
    followDevice.set(deviceID);
  }
}

</script>


<div>
 <Paper variant="unelevated">
    <Content>
        Which Device to follow, and device list.
    </Content>
  </Paper>
</div>
<div class="columns margins" style="width: fit-content;">
  <div>
    <Select bind:value label="Follow Device" style="min-width: 300px;">
      {#each deviceList as device}
        <Option value={device}>{device}</Option>
      {/each}
    </Select>
    <pre class="status">Selected: {value}</pre>
  </div>
</div>

<style>
</style>