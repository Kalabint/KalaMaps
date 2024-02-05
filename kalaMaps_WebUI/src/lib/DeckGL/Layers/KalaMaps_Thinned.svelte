<script>
    import { TileLayer } from "@deck.gl/geo-layers";
    import { BitmapLayer } from "@deck.gl/layers"; // Import BitmapLayer
    import { fetchWMSTile, kalaMapsConfig } from './utils';
  
    export function createKalaMapsThinnedLayer() {
        // kalaMaps Layer
        const kalaMapsLayer = new TileLayer({
          id: 'kalaMapsLayer',
          getTileData: ({ x, y, z }) => {
            console.log(z)
            const config = kalaMapsConfig.find(c => z >= c.minZoom && z <= c.maxZoom);
            const kalaMaps_TimeRange = 'P60D/PRESENT';
            if (config) {
              return fetchWMSTile(x, y, z, config.layerName, kalaMaps_TimeRange);
            }
            return null; // Example: Do not render a layer if no match is found.
          },
          maxZoom: 25,
          minZoom: 0,
          tileSize: 128,
          pickable: true,
          renderSubLayers: props => {
            const { bbox: { west, south, east, north } } = props.tile;
            return new BitmapLayer(props, {
              data: null,
              image: props.data,
              bounds: [west, south, east, north]
            });
          }
        });
    }

</script>
