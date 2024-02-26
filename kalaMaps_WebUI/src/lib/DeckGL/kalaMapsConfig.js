import { writable } from 'svelte/store';

// Initializes the store with the default map center and zoom level
export const viewStateStore = writable({
  longitude: 8.5403,
  latitude: 47.378,
  zoom: 15,
  maxZoom: 25,
  pitch: 0,
  bearing: 0
});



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

export const kalaMapLayerSettings = writable({
  GEOSERVER: {
    KalaMapsHistory: {
      baseUrl: "https://media.example.com/kalaMaps/geoserver/KalaMaps/wms",
      minVisibleZoom: 0,
      maxVisibleZoom: 24,
      layerToggle: true,
      WMS: {
        version: '1.1.0',
        layers: 'kalaMaps_256m_128min',
        SLD_Config: {
          styles: [ 'Speed based Styler 0-200kmh', 'Speed based Styler 0-60kmh', 'Speed based Styler 0-20kmh', 'Device ID based Styler', 'Disabled' ],
          styles_index: 0,
        },
        format: 'image/png',
        transparent: true,
        srs: 'EPSG:4326',
        TILEMATRIXSET: 'EPSG:4326_128',
        width: 128,
        height: 128,
        TimeRange_Config: {
          Current_TimeRange: 'P365D/PRESENT', // Can be a ISO8061 String or a Geoserver Timerange
          TimeRangePresets: [ 'P10Y/PRESENT', 'P3Y/PRESENT', 'P2Y/PRESENT', 'P365D/PRESENT', 'P180D/PRESENT', 'P90D/PRESENT', 'P60D/PRESENT', 'P30D/PRESENT', 'P14D/PRESENT', 'P7D/PRESENT'],
          CustomTimeRange: '2024-01-02T00:00:00/2024-02-02T00:00:00',
        },
        dim_speed: '0:600',
        DIM_deviceid: '1,2,10,12,13,14,15,17,19,22,28,30,31,32,33,34,35,36,38',
      },
      deckgl: {
        id: 'kalaMapsLayer_History',
        maxZoom: 25,
        minZoom: 0,
        tileSize: 128,
        pickable: true,
      }
    },
    KalaMaps_LiveData: {
      baseUrl: "https://media.example.com/kalaMaps/geoserver/KalaMaps/wms",
      minVisibleZoom: 15,
      maxVisibleZoom: 24,
      layerToggle: 'False',
      WMS: {
        version: '1.1.0',
        layers: 'kalaMaps_LiveData',
        SLD_Config: {
          styles: [ 'Speed based Styler 0-200kmh', 'Speed based Styler 0-60kmh', 'Speed based Styler 0-20kmh', 'Device ID based Styler', 'Disabled' ],
          styles_index: 0,
        },
        format: 'image/png',
        transparent: true,
        srs: 'EPSG:4326',
        TILEMATRIXSET: 'EPSG:4326_128',
        width: 128,
        height: 128,
        TimeRange_Config: {
          Current_TimeRange: 'P3D/PRESENT', // Can be a ISO8061 String or a Geoserver Timerange
          TimeRangePresets: [ 'P14D/PRESENT', 'P7D/PRESENT', 'P3D/PRESENT', 'P2D/PRESENT', 'P1D/PRESENT', 'PT6H/PRESENT' ],
          CustomTimeRange: '2024-01-02T00:00:00/2024-02-02T00:00:00',
        },
        dim_speed: '0:600',
        DIM_deviceid: '1',
      },
      deckgl: {
        id: 'kalaMapsLayer_Live',
        maxZoom: 25,
        minZoom: 0,
        tileSize: 128,
        pickable: true,
      }
    }
  },
});


export const scatterplot_data = writable([
  { position: [8.536675598860770, 47.37375052716033], size: 20, color: [255, 0, 0, 255]},
  { position: [8.5403, 47.3779], size: 50, color: [0, 255, 0, 255]},
  { position: [8.5403, 47.3779], size: 50, color: [0, 0, 0, 255]},
  { position: [8.5403, 47.3779], size: 10, color: [0, 0, 255, 255]}
])


export const iconLayer_data = writable([
])
