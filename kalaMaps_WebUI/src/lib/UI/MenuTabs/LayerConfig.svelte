<script>
  import { writable } from 'svelte/store';
  import Accordion, { Panel, Header, Content } from '@smui-extra/accordion';
  import TextField from '@smui/textfield';
  import { kalaMapLayerSettings } from '../../DeckGL/kalaMapsConfig.js';

  function updateLayerSetting(layerKey, settingKey, value) {
    kalaMapLayerSettings.update($settings => {
      let newSettings = { ...$settings }; // Ensure reactivity with a new object
      // Navigate through nested properties
      if (newSettings.GEOSERVER[layerKey]) {
        if (settingKey in newSettings.GEOSERVER[layerKey]) {
          newSettings.GEOSERVER[layerKey][settingKey] = value;
        } else if (settingKey.startsWith('WMS.')) {
          const wmsKey = settingKey.split('.')[1];
          newSettings.GEOSERVER[layerKey].WMS[wmsKey] = value;
        }
      }
      return newSettings;
    });
  }
</script>

<div class="accordion-container">
  <Accordion>
    {#each Object.keys($kalaMapLayerSettings.GEOSERVER) as layerKey}
      <Panel>
        <Header>{layerKey}</Header>
        <Content>
          <div>
            <!-- Existing Style Selector -->
            <label for="style-select-{layerKey}">Style:</label>
            <select id="style-select-{layerKey}" on:change={(e) => updateLayerSetting(layerKey, 'WMS.SLD_Config.styles_index', $kalaMapLayerSettings.GEOSERVER[layerKey].WMS.SLD_Config.styles.findIndex(style => style === e.target.value))}>
              {#each $kalaMapLayerSettings.GEOSERVER[layerKey].WMS.SLD_Config.styles as style, index}
                <option value={style} selected={index === $kalaMapLayerSettings.GEOSERVER[layerKey].WMS.SLD_Config.SLD_Config.styles_index}>{style}</option>
              {/each}
            </select>
            <br>
            <!-- Time Range Field -->
            <TextField label="Time Range" value={$kalaMapLayerSettings.GEOSERVER[layerKey].WMS.TimeRange} on:change={(e) => updateLayerSetting(layerKey, 'WMS.TimeRange', e.target.value)} />
          </div>
        </Content>
      </Panel>
    {/each}
  </Accordion>
</div>
