/**
 * Where MapLibre's worker is. A bundled MapLibre cannot find it beside itself, so every
 * module that makes a map imports this one.
 */
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);
