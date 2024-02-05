   // Configuration for kalaMaps
    export const kalaMapsLayerConfig = [
        { minZoom: 0, maxZoom: 5, layerName: 'kalaMaps_10000m_2880min' },
        { minZoom: 5, maxZoom: 9, layerName: 'kalaMaps_1000m_720min' },
        { minZoom: 9, maxZoom: 10, layerName: 'kalaMaps_500m_360min' },
        { minZoom: 10, maxZoom: 11, layerName: 'kalaMaps_256m_128min' },
        { minZoom: 11, maxZoom: 12, layerName: 'kalaMaps_128m_64min' },
        { minZoom: 12, maxZoom: 14, layerName: 'kalaMaps_64m_32min' },
        { minZoom: 14, maxZoom: 18, layerName: 'kalaMaps_32m_16min' },
        { minZoom: 18, maxZoom: 19, layerName: 'kalaMaps_16m_16min' },
        { minZoom: 19, maxZoom: 21, layerName: 'kalaMaps_8m_16min' },
        { minZoom: 21, maxZoom: 24, layerName: 'kalaMaps_LiveData' }
      ];

// MapLayerSettings store
export const kalaMapLayerSettings = writable({
  dim_speed: '0:600',
  DIM_deviceid: '1,12,14,28,30,31,32,33,34,35,36,38',
  TimeRange: 'P6000D/PRESENT',
  Styles: 'Device based Styler',    
});