<script>
	import SveltyPicker, { config } from 'svelty-picker';
	import { de } from 'svelty-picker/i18n';

	config.i18n = de;
	config.weekStart = 1;

    function handleDateRangeChange(layerName, range) {
    if (range && range.start && range.end) {
      const formattedRange = `${range.start.toISOString()}/${range.end.toISOString()}`;
      updateLayerSetting(layerName, 'WMS.TimeRange_Config.CustomTimeRange', formattedRange);
      updateLayerSetting(layerName, 'WMS.TimeRange_Config.Current_TimeRange', formattedRange);
    }
  }
</script>

<div style="display:flex;gap:1rem">
	<div>
		<h3>Date Picker Test</h3>
        <SveltyPicker 
        isRange = {true}
        mode = {"datetime"}
        autoCommit={true}
        format = {"yyyy-mm-dd hh:mm:ss"}
        on:commit={(event) => handleDateRangeChange(layerName, event.detail)}
      />
	</div>
</div>
