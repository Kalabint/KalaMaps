<script>
  import { derived, writable, get } from 'svelte/store';
  import { deviceData, selectedDeviceIDs, followDevice } from '../../store.js';
  import List, { Item, Text } from '@smui/list';
  import Icon from '@smui/icon-button';
  import Switch from '@smui/switch';
  import FormField from '@smui/form-field';
  import Button from '@smui/button';
  
  
  let localSelectedDeviceIDs = []; // Local state to interact with the Switch component
  selectedDeviceIDs.subscribe(value => {
    localSelectedDeviceIDs = value; // Keep local state in sync with store
  });

  let devices = derived([deviceData, selectedDeviceIDs], ([$deviceData]) => {
    return Object.values($deviceData ?? {}).map(device => ({
      ...device,
    }));
  });

  let currentFollowDevice;
  followDevice.subscribe($followDevice => {
    currentFollowDevice = $followDevice;
  });

  function toggleFollowDevice(deviceId, event) {
    event.stopPropagation();
    followDevice.set(deviceId === currentFollowDevice ? null : deviceId);
  }
  function toggleAllDevices() {
    const allDeviceIds = Object.values(get(deviceData)).map(device => device.deviceId);
    const currentSelectedIds = get(selectedDeviceIDs);

    if (currentSelectedIds.length < allDeviceIds.length) {
      // If not all devices are selected, select all
      selectedDeviceIDs.set(allDeviceIds);
    } else {
      // If all devices are selected, clear the selection
      selectedDeviceIDs.set([]);
    }
  }

</script>

<div class="device-list">
  <Button on:click={toggleAllDevices} style="margin-bottom: 8px;">
    {#if $selectedDeviceIDs.length === Object.values($devices).length}
      Deselect all 
    {:else}
      Select all Devices
    {/if}
  </Button>
  <List>
    {#each $devices as device (device.deviceId)}
    <Item class="device-item">
      <div class="device-content">
        <FormField>
          <Switch
          bind:group={$selectedDeviceIDs}
          value={device.deviceId}
        />
          <span slot="label">{device.name} (ID{device.deviceId}){device.disabled ? ' (disabled)' : ''}</span>
        </FormField>
      </div>
      <Icon class="material-icons" on:click={event => {event.stopPropagation(); toggleFollowDevice(device.deviceId, event);}}>
        {currentFollowDevice === device.deviceId ? 'near_me' : 'near_me_disabled'}
      </Icon>
    </Item>
    {/each}
  </List>
</div>





<style>
  .device-list .List {
    /* Ensures the list fills its container */
    width: 100%;
  }
  
  .device-item {
    display: flex;
    align-items: center;
    justify-content: space-between; /* Spaces out the main content and the icon */
    width: 100%; /* Ensures the item stretches to fill the container */
  }
  
  .device-content {
    display: flex;
    align-items: center;
    flex-grow: 1; /* Allows the content to take up available space, pushing the icon to the end */
  }
  
  .material-icons {
    /* Additional spacing can be applied here if needed */
    margin-left: 16px; /* Example spacing */
    cursor: pointer;
  }
  
  </style>