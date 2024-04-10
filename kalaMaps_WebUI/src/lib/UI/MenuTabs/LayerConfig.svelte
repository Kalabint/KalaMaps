<script>
  import { writable } from 'svelte/store';
  import Accordion, { Panel, Header, Content } from '@smui-extra/accordion';
  import Select, { Option } from '@smui/select';
  import SveltyPicker from 'svelty-picker';
  import { kalaMapLayerSettings } from '../../DeckGL/kalaMapsConfig.js';
  import DateTimePicker from './LayerConfig.DateTimePicker.svelte';

  let customTimeRangeSelection = {}; // Initialize as empty object

  // Ensure reactivity by explicitly updating the store or reactive variables
  function updateCustomTimeRangeSelection(layerName, isSelected) {
    customTimeRangeSelection = { ...customTimeRangeSelection, [layerName]: isSelected };
  }

  function updateLayerSetting(layerKey, settingKey, value) {
    kalaMapLayerSettings.update($settings => {
      let newSettings = { ...$settings };
      let target = newSettings.GEOSERVER[layerKey];
      if (!target) return newSettings;
      
      let path = settingKey.split('.');
      for (let i = 0; i < path.length - 1; i++) {
        if (!target[path[i]]) {
          target[path[i]] = {};
        }
        target = target[path[i]];
      }
      target[path[path.length - 1]] = value;
      return newSettings;
    });
  }

  function handleDateRangeChange(layerName, range) {
    if (range && range.start && range.end) {
      const formattedRange = `${range.start.toISOString()}/${range.end.toISOString()}`;
      updateLayerSetting(layerName, 'WMS.TimeRange_Config.CustomTimeRange', formattedRange);
      updateLayerSetting(layerName, 'WMS.TimeRange_Config.Current_TimeRange', formattedRange);
    }
  }
</script>

{#each Object.entries($kalaMapLayerSettings.GEOSERVER) as [layerName, layerConfig], index}
  <Accordion>
    <Panel>
      <Header>{layerName}</Header>
      <Content>
         <Select label="Styles" style="min-width: 300px;" bind:value={layerConfig.WMS.SLD_Config.styles_index} on:change={(event) => updateLayerSetting(layerName, 'WMS.SLD_Config.styles_index', parseInt(event.target.value))}>
          {#each layerConfig.WMS.SLD_Config.styles as style, index}
            <Option value={index}>{style}</Option>
          {/each}
        </Select>
        <br>
        <Select label="Time Range" style="min-width: 300px;" bind:value={layerConfig.WMS.TimeRange_Config.Current_TimeRange} on:change={(event) => {
          updateLayerSetting(layerName, 'WMS.TimeRange_Config.Current_TimeRange', event.target.value);
          updateCustomTimeRangeSelection(layerName, event.target.value === 'Custom');
        }}>
          {#each layerConfig.WMS.TimeRange_Config.TimeRangePresets as timeRange}
            <Option value={timeRange}>{timeRange}</Option>
          {/each}
          <Option value="Custom">Custom</Option>
        </Select>
        {#if customTimeRangeSelection[layerName]}
          <div>
            <SveltyPicker
              mode="range"
              type="datetime"
              autoCommit={true}
              on:commit={(event) => handleDateRangeChange(layerName, event.detail)}
            />
          </div>
        {/if}
      </Content>
    </Panel>
  </Accordion>
{/each}

<DateTimePicker />


<style>
.mdc-menu-surface--open {
  z-index: 9999 !important; /* Increase to ensure it's on top */
}


</style>