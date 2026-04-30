/**
 * Trip Replay Web Worker
 *
 * Manages three typed-array gravity zones per device:
 *   arr_far  — full date-range skeleton  (kalaMaps_8192m)
 *   arr_mid  — ±7 days around playhead   (kalaMaps_128m, 12 h chunks)
 *   arr_near — ±2 days around playhead   (tableForZoom(currentZoom), 3 h chunks)
 *
 * Messages IN  (from main thread):
 *   LOAD    { deviceIds, tStart, tEnd, zoom, layerConfig }
 *   SEEK    { ts, zoom }
 *   ZOOM    { zoom }
 *   UNLOAD  {}
 *
 * Messages OUT (to main thread):
 *   SKELETON_READY  { deviceId }
 *   PINNED          { deviceId }
 *   POSITIONS       { generation, positions: { [deviceId]: {lat,lng,speed,bearing} } }
 */

// ── Constants ─────────────────────────────────────────────────────────────────

const NEAR_ZONE_MS    = 2 * 24 * 60 * 60 * 1000;  // ±2 days
const MID_ZONE_MS     = 7 * 24 * 60 * 60 * 1000;  // ±7 days
const BLEND_WINDOW_MS = 30 * 60 * 1000;             // 30-min blend at zone edges
const CHUNK_OVERLAP   = 15 * 60 * 1000;             // 15-min chunk overlap
const NEAR_CHUNK_MS   = 3  * 60 * 60 * 1000;        // 3 h near chunks
const MID_CHUNK_MS    = 12 * 60 * 60 * 1000;        // 12 h mid chunks
const LOAD_THRESHOLD  = 60_000;                      // min playhead Δ before re-checking chunks

const NEAR_SIZE = 200_000;
const MID_SIZE  = 150_000;
const FAR_SIZE  = 400_000;

const MID_TABLE = 'kalaMaps_128m_64min';
const FAR_TABLE = 'kalaMaps_8192m_2048min';
const FINE_TABLE = 'kalaMaps_8m_64min';

// ── Types ─────────────────────────────────────────────────────────────────────

interface LayerEntry { minZoom: number; maxZoom: number; layerName: string; }

interface RawPosition { ts: number; lat: number; lng: number; speed: number; course: number; }

interface Zone {
  ts:    Float64Array;
  lat:   Float64Array;
  lng:   Float64Array;
  spd:   Float32Array;
  crs:   Float32Array;
  count: number;
}

interface DeviceState {
  deviceId:  number;
  tStart:    number;
  tEnd:      number;
  far:       Zone;
  mid:       Zone;
  near:      Zone;
  nearTable: string;
  lastLoadTs: number;
}

// ── Module state ──────────────────────────────────────────────────────────────

let layerConfig: LayerEntry[] = [];
let devices     = new Map<number, DeviceState>();
let registry    = new Map<string, true>();
let generation  = 0;
let currentZoom = 14;
let abortCtrl   = new AbortController();

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeZone(size: number): Zone {
  return {
    ts:    new Float64Array(size),
    lat:   new Float64Array(size),
    lng:   new Float64Array(size),
    spd:   new Float32Array(size),
    crs:   new Float32Array(size),
    count: 0
  };
}

function tableForZoom(zoom: number): string {
  for (const l of layerConfig) {
    if (zoom >= l.minZoom && zoom < l.maxZoom && l.layerName !== 'tc_positions')
      return l.layerName;
  }
  return FINE_TABLE;
}

function zoomForTable(name: string): number {
  return layerConfig.find(l => l.layerName === name)?.minZoom ?? 0;
}

function snapToBlock(ts: number, blockMs: number): number {
  return Math.floor(ts / blockMs) * blockMs;
}

function chunkKey(deviceId: number, tag: string, blockTs: number): string {
  return `${deviceId}_${tag}_${blockTs}`;
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

async function fetchPositions(
  deviceId: number,
  from: number,
  to: number,
  zoom: number,
  signal: AbortSignal
): Promise<RawPosition[]> {
  try {
    const url = `/api/trip-replay/${deviceId}` +
      `?from=${encodeURIComponent(new Date(from).toISOString())}` +
      `&to=${encodeURIComponent(new Date(to).toISOString())}` +
      `&zoom=${zoom}`;
    const res = await fetch(url, { credentials: 'include', signal });
    if (!res.ok) return [];
    const body = await res.json();
    return (body.positions ?? []) as RawPosition[];
  } catch {
    return [];
  }
}

// ── Zone insertion ────────────────────────────────────────────────────────────

function insertSorted(zone: Zone, positions: RawPosition[]): void {
  if (!positions.length) return;

  // Append new positions
  let write = zone.count;
  for (let i = 0; i < positions.length && write < zone.ts.length; i++) {
    zone.ts[write]  = positions[i].ts;
    zone.lat[write] = positions[i].lat;
    zone.lng[write] = positions[i].lng;
    zone.spd[write] = positions[i].speed;
    zone.crs[write] = positions[i].course;
    write++;
  }
  zone.count = write;

  // Sort by ts using index array (avoids copying large typed arrays repeatedly)
  const idx = Array.from({ length: zone.count }, (_, i) => i);
  idx.sort((a, b) => zone.ts[a] - zone.ts[b]);

  const tTmp = new Float64Array(zone.count);
  const aTmp = new Float64Array(zone.count);
  const oTmp = new Float64Array(zone.count);
  const sTmp = new Float32Array(zone.count);
  const cTmp = new Float32Array(zone.count);
  for (let i = 0; i < zone.count; i++) {
    tTmp[i] = zone.ts[idx[i]];
    aTmp[i] = zone.lat[idx[i]];
    oTmp[i] = zone.lng[idx[i]];
    sTmp[i] = zone.spd[idx[i]];
    cTmp[i] = zone.crs[idx[i]];
  }
  zone.ts.set(tTmp);
  zone.lat.set(aTmp);
  zone.lng.set(oTmp);
  zone.spd.set(sTmp);
  zone.crs.set(cTmp);

  // Deduplicate consecutive equal timestamps in-place
  let w = 0;
  for (let r = 0; r < zone.count; r++) {
    if (w === 0 || zone.ts[r] !== zone.ts[w - 1]) {
      if (w !== r) {
        zone.ts[w]  = zone.ts[r];
        zone.lat[w] = zone.lat[r];
        zone.lng[w] = zone.lng[r];
        zone.spd[w] = zone.spd[r];
        zone.crs[w] = zone.crs[r];
      }
      w++;
    }
  }
  zone.count = w;
}

// ── Interpolation ─────────────────────────────────────────────────────────────

function bsearch(ts: Float64Array, count: number, target: number): number {
  let lo = 0, hi = count - 1, result = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= target) { result = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return result;
}

function interpZone(zone: Zone, ts: number): { lat: number; lng: number; speed: number; bearing: number } | null {
  if (zone.count < 1) return null;
  const i = bsearch(zone.ts, zone.count, ts);
  const j = Math.min(i + 1, zone.count - 1);
  const a  = zone.ts[i], b = zone.ts[j];
  const t  = (b === a) ? 0 : Math.max(0, Math.min(1, (ts - a) / (b - a)));
  return {
    lat:     zone.lat[i] + (zone.lat[j] - zone.lat[i]) * t,
    lng:     zone.lng[i] + (zone.lng[j] - zone.lng[i]) * t,
    speed:   zone.spd[i] + (zone.spd[j] - zone.spd[i]) * t,
    bearing: zone.crs[i]
  };
}

function blendPos(
  a: { lat: number; lng: number; speed: number; bearing: number },
  b: { lat: number; lng: number; speed: number; bearing: number },
  w: number
) {
  return {
    lat:     a.lat     + (b.lat     - a.lat)     * w,
    lng:     a.lng     + (b.lng     - a.lng)     * w,
    speed:   a.speed   + (b.speed   - a.speed)   * w,
    bearing: a.bearing + (b.bearing - a.bearing) * w
  };
}

// ── Top-down blended lookup ───────────────────────────────────────────────────

function getPosition(
  state: DeviceState,
  ts: number,
  playheadTs: number
): { lat: number; lng: number; speed: number; bearing: number } | null {
  const nearFar    = playheadTs + NEAR_ZONE_MS;
  const nearBlend  = nearFar - BLEND_WINDOW_MS;
  const midFar     = playheadTs + MID_ZONE_MS;
  const midBlend   = midFar - BLEND_WINDOW_MS;

  // Pure near zone
  if (ts <= nearBlend && state.near.count > 0)
    return interpZone(state.near, ts);

  // Near→mid blend
  if (ts <= nearFar && state.near.count > 0 && state.mid.count > 0) {
    const w = (ts - nearBlend) / BLEND_WINDOW_MS;
    const a = interpZone(state.near, ts);
    const b = interpZone(state.mid,  ts);
    if (a && b) return blendPos(a, b, w);
    return a ?? b;
  }

  // Pure mid zone
  if (ts <= midBlend && state.mid.count > 0)
    return interpZone(state.mid, ts);

  // Mid→far blend
  if (ts <= midFar && state.mid.count > 0 && state.far.count > 0) {
    const w = (ts - midBlend) / BLEND_WINDOW_MS;
    const a = interpZone(state.mid, ts);
    const b = interpZone(state.far, ts);
    if (a && b) return blendPos(a, b, w);
    return a ?? b;
  }

  // Far zone fallback
  return state.far.count > 0 ? interpZone(state.far, ts) : null;
}

// ── Skeleton load (8192m full range + 8m endpoint pinning) ───────────────────

async function loadSkeleton(state: DeviceState, signal: AbortSignal): Promise<void> {
  const farZoom = zoomForTable(FAR_TABLE);
  const positions = await fetchPositions(state.deviceId, state.tStart, state.tEnd, farZoom, signal);
  if (signal.aborted) return;

  state.far.count = 0;
  insertSorted(state.far, positions);

  // Use p95 speed to exclude GPS-glitch outliers (raw max is unreliable with bad fixes)
  let maxSpeed = 1;
  if (state.far.count > 0) {
    const speeds = Array.from(state.far.spd.subarray(0, state.far.count)).sort((a, b) => a - b);
    const p95idx = Math.floor(speeds.length * 0.95);
    maxSpeed = Math.max(1, speeds[p95idx] ?? speeds[speeds.length - 1]);
  }
  postMessage({ type: 'SKELETON_READY', deviceId: state.deviceId, maxSpeed });

  // Pin tStart and tEnd to 8m table for spatial accuracy
  const fineZoom = zoomForTable(FINE_TABLE);
  const [startPts, endPts] = await Promise.all([
    fetchPositions(state.deviceId, state.tStart, state.tStart + 5 * 60_000, fineZoom, signal),
    fetchPositions(state.deviceId, state.tEnd   - 5 * 60_000, state.tEnd,   fineZoom, signal)
  ]);
  if (signal.aborted) return;

  const startPt = startPts[0];
  const endPt   = endPts[endPts.length - 1];

  if (startPt && state.far.count > 0) {
    state.far.ts[0]  = startPt.ts;
    state.far.lat[0] = startPt.lat;
    state.far.lng[0] = startPt.lng;
    state.far.spd[0] = startPt.speed;
    state.far.crs[0] = startPt.course;
  }
  if (endPt && state.far.count > 0) {
    const last = state.far.count - 1;
    state.far.ts[last]  = endPt.ts;
    state.far.lat[last] = endPt.lat;
    state.far.lng[last] = endPt.lng;
    state.far.spd[last] = endPt.speed;
    state.far.crs[last] = endPt.course;
  }

  postMessage({ type: 'PINNED', deviceId: state.deviceId });
}

// ── Near/mid chunk loading ────────────────────────────────────────────────────

async function loadNearChunks(
  state: DeviceState,
  playheadTs: number,
  zoom: number,
  signal: AbortSignal
): Promise<void> {
  const table = tableForZoom(zoom);

  // Zoom bracket changed — invalidate near zone and bump generation
  if (table !== state.nearTable) {
    state.near.count = 0;
    state.nearTable  = table;
    generation++;
    // Evict near-zone registry entries for this device
    for (const key of registry.keys()) {
      if (key.startsWith(`${state.deviceId}_near_`)) registry.delete(key);
    }
  }

  const rangeStart = playheadTs - NEAR_ZONE_MS;
  const rangeEnd   = playheadTs + NEAR_ZONE_MS;
  let   block      = snapToBlock(rangeStart, NEAR_CHUNK_MS);

  while (block < rangeEnd) {
    const key = chunkKey(state.deviceId, `near_${table}`, block);
    if (!registry.has(key)) {
      registry.set(key, true);
      const pts = await fetchPositions(
        state.deviceId,
        block - CHUNK_OVERLAP,
        block + NEAR_CHUNK_MS + CHUNK_OVERLAP,
        zoom,
        signal
      );
      if (!signal.aborted) insertSorted(state.near, pts);
    }
    block += NEAR_CHUNK_MS;
  }

  // Evict stale near blocks
  for (const key of registry.keys()) {
    if (!key.startsWith(`${state.deviceId}_near_`)) continue;
    const blockTs = Number(key.split('_').at(-1));
    if (blockTs + NEAR_CHUNK_MS < rangeStart - CHUNK_OVERLAP) registry.delete(key);
  }
}

async function loadMidChunks(
  state: DeviceState,
  playheadTs: number,
  signal: AbortSignal
): Promise<void> {
  const zoom       = zoomForTable(MID_TABLE);
  const rangeStart = playheadTs - MID_ZONE_MS;
  const rangeEnd   = playheadTs + MID_ZONE_MS;
  let   block      = snapToBlock(rangeStart, MID_CHUNK_MS);

  while (block < rangeEnd) {
    const key = chunkKey(state.deviceId, MID_TABLE, block);
    if (!registry.has(key)) {
      registry.set(key, true);
      const pts = await fetchPositions(
        state.deviceId,
        block - CHUNK_OVERLAP,
        block + MID_CHUNK_MS + CHUNK_OVERLAP,
        zoom,
        signal
      );
      if (!signal.aborted) insertSorted(state.mid, pts);
    }
    block += MID_CHUNK_MS;
  }

  // Evict stale mid blocks
  for (const key of registry.keys()) {
    if (!key.startsWith(`${state.deviceId}_${MID_TABLE}_`)) continue;
    const blockTs = Number(key.split('_').at(-1));
    if (blockTs + MID_CHUNK_MS < rangeStart - CHUNK_OVERLAP) registry.delete(key);
  }
}

// ── Message handler ───────────────────────────────────────────────────────────

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;

  if (msg.type === 'LOAD') {
    // Abort all in-flight requests from the previous trip
    abortCtrl.abort();
    abortCtrl = new AbortController();
    const signal = abortCtrl.signal;

    layerConfig = msg.layerConfig as LayerEntry[];
    currentZoom = msg.zoom ?? 14;
    devices.clear();
    registry.clear();
    generation++;

    for (const deviceId of msg.deviceIds as number[]) {
      const state: DeviceState = {
        deviceId,
        tStart:     msg.tStart,
        tEnd:       msg.tEnd,
        far:        makeZone(FAR_SIZE),
        mid:        makeZone(MID_SIZE),
        near:       makeZone(NEAR_SIZE),
        nearTable:  tableForZoom(currentZoom),
        lastLoadTs: -Infinity
      };
      devices.set(deviceId, state);
      // Fire and forget — skeleton loads in background
      loadSkeleton(state, signal);
    }
    return;
  }

  if (msg.type === 'UNLOAD') {
    abortCtrl.abort();
    devices.clear();
    registry.clear();
    return;
  }

  if (msg.type === 'ZOOM') {
    currentZoom = msg.zoom;
    return;
  }

  if (msg.type === 'SEEK') {
    const ts   = msg.ts   as number;
    const zoom = msg.zoom as number ?? currentZoom;
    const gen  = generation;
    currentZoom = zoom;

    const positions: Record<number, { lat: number; lng: number; speed: number; bearing: number }> = {};

    for (const [deviceId, state] of devices) {
      // Trigger chunk loading only when playhead moved significantly
      if (Math.abs(ts - state.lastLoadTs) >= LOAD_THRESHOLD) {
        state.lastLoadTs = ts;
        // Fire and forget — chunks load in background
        loadNearChunks(state, ts, zoom, abortCtrl.signal);
        loadMidChunks(state, ts, abortCtrl.signal);
      }

      const pos = getPosition(state, ts, ts);
      if (pos) positions[deviceId] = pos;
    }

    // Discard if a zoom bracket change bumped the generation mid-flight
    if (generation === gen) {
      postMessage({ type: 'POSITIONS', generation: gen, positions });
    }
  }
};
