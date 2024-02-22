<script>
  import { writable } from 'svelte/store';
  import Accordion, { Panel, Header, Content } from '@smui-extra/accordion';
  import Select, { Option } from '@smui/select';
  import { kalaMapLayerSettings } from '../../DeckGL/kalaMapsConfig.js';

  // Corrected function to ensure console logging
  function updateLayerSetting(layerKey, settingKey, value) {
    console.log('Updating LayerSettings for', layerKey, 'with', settingKey, '=', value);
    kalaMapLayerSettings.update($settings => {
      let newSettings = { ...$settings };
      if (newSettings.GEOSERVER[layerKey]) {
        let path = settingKey.split('.');
        let target = newSettings.GEOSERVER[layerKey];
        for (let i = 0; i < path.length - 1; i++) { // Navigate to the correct nested object
          target = target[path[i]] || {};
        }
        target[path[path.length - 1]] = value; // Update the target value
      }
      return newSettings;
    });
  }
</script>

{#each Object.entries($kalaMapLayerSettings.GEOSERVER) as [layerName, layerConfig]}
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
        <Select label="Time Range" style="min-width: 300px;" bind:value={layerConfig.WMS.TimeRange_Config.Current_TimeRange} on:change={(event) => updateLayerSetting(layerName, 'WMS.TimeRange_Config.Current_TimeRange', event.target.value)}>
          {#each layerConfig.WMS.TimeRange_Config.TimeRangePresets as timeRange}
            <Option value={timeRange}>{timeRange}</Option>
          {/each}
        </Select>
        <!-- Add more UI elements as needed for other configurations -->
      </Content>
    </Panel>
  </Accordion>
{/each}
