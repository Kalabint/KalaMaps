import { writable, derived, get } from 'svelte/store';
import { logger } from '$lib/logger';
import { polygonToCells } from 'h3-js'; // Import polygonToCells
import type { LngLatBounds } from 'maplibre-gl'; // Import MapLibre bounds type

// --- Configuration ---
const TILE_RESOLUTION = 8; // Coarse resolution for requests
const DEBOUNCE_DELAY_MS = 300;
const BOUNDS_BUFFER_FACTOR = 0.15;
const MAX_BATCH_SIZE = 100; // Max COARSE tile IDs per API request
const MAX_CONCURRENT_BATCHES = 4;
const DIRECTION_BINS = {
    'All': null, 'N': '0-90', 'NE': '45-135', 'E': '90-180', 'SE': '135-225',
    'S': '180-270', 'SW': '225-315', 'W': '270-360', 'NW': '315-45'
};
const AVAILABLE_DATA_RESOLUTIONS = [3, 5, 6, 8, 9, 10, 11, 13];
const DEFAULT_DATA_RESOLUTION = 11; // Set a default

// --- Types ---
interface H3StatBin {
    num_points: number;
    average_speed: number | null;
    // Add other stats if needed later (e.g., std_dev_speed)
    [key: string]: number | null | string;
}
interface H3CellWithBins {
    h3Index: string;
    bins: Record<string, H3StatBin>;
}
interface FilteredH3Cell {
     h3Index: string;
     stats: H3StatBin; // Include the full stats for the selected bin
}
// Simple bounds interface if MapLibre type is not desired
// interface MapBounds {
//     _sw: { lng: number; lat: number };
//     _ne: { lng: number; lat: number };
// }


// --- Internal State Stores ---
// Cache for fine-resolution data, keyed by fine H3 index
const _h3CellsWithStats = writable<Map<string, H3CellWithBins>>(new Map()); // The main cache
// Set to track requested coarse TILE_RESOLUTION cells to prevent re-requesting entire coarse areas
const _requestedTileIds = writable<Set<string>>(new Set()); 
const _isFetching = writable<boolean>(false);
const _activeFetchCount = writable<number>(0);
const _fetchDebounceTimer = writable<NodeJS.Timeout | null>(null); // Use NodeJS.Timeout for server/browser compatibility
// Store the resolution the current cache is primarily for
const _currentDataResolution = writable<number | null>(null); 

// --- Publicly Writable Stores ---
export const selectedAngle = writable<number | null>(null); // Angle from joystick (null means 'All')
// New store for user's resolution choice
export const selectedDataResolution = writable<number>(DEFAULT_DATA_RESOLUTION); 

// --- Internal Helper Functions ---

// Fetches fine data for a batch of coarse tile IDs at a specific target data resolution
async function fetchFineDataForTiles(tileIdBatch: string[], targetDataResolution: number): Promise<H3CellWithBins[] | null> {
    if (!tileIdBatch || tileIdBatch.length === 0) {
        return [];
    }
    _activeFetchCount.update(n => n + 1);
    _isFetching.set(get(_activeFetchCount) > 0);
    // logger.debug(`[h3DataStore] Fetching fine data (Res ${targetDataResolution}) for ${tileIdBatch.length} coarse tiles (Res ${TILE_RESOLUTION})`);

    try {
        const apiUrl = `/api/h3-tile-data`; // New API endpoint
        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ 
                tileIds: tileIdBatch, 
                dataResolution: targetDataResolution 
            })
        });

        if (!response.ok) {
            logger.error(`[h3DataStore] Error fetching H3 tile data batch: ${response.status} ${response.statusText}`, { url: apiUrl });
            return null;
        }

        const result = await response.json();
        if (result && Array.isArray(result.cells)) {
            // logger.debug(`[h3DataStore] Received ${result.cells.length} fine cells for batch.`);
            return result.cells as H3CellWithBins[];
        } else {
            logger.warn('[h3DataStore] Received invalid data structure from h3-tile-data API', { result });
            return null;
        }
    } catch (error: any) {
        logger.error('[h3DataStore] Error during fetchFineDataForTiles', { message: error.message });
        return null;
    } finally {
        _activeFetchCount.update(n => Math.max(0, n - 1));
        _isFetching.set(get(_activeFetchCount) > 0);
    }
}

// Merges fine-resolution data into the main cache and marks coarse tiles as requested
function mergeFetchedData(fetchedFineCells: H3CellWithBins[] | null, requestedCoarseTiles: string[]) {
    if (fetchedFineCells && fetchedFineCells.length > 0) {
        _h3CellsWithStats.update(currentMap => {
            const newMap = new Map(currentMap);
            let newCount = 0;
            fetchedFineCells.forEach(newCellData => {
                // Simple overwrite/add - assuming API returns the definitive data for the requested resolution
                if (!newMap.has(newCellData.h3Index)) newCount++;
                newMap.set(newCellData.h3Index, newCellData);
            });
            // Optional: LRU eviction if newMap.size exceeds limit
            logger.debug(`[h3DataStore] Merged ${fetchedFineCells.length} fine cells. New: ${newCount}. Total cached fine cells: ${newMap.size}`);
            return newMap;
        });
    }
    // Mark these coarse tiles as requested, even if the fetch returned no data for them
    _requestedTileIds.update(currentSet => {
        const newSet = new Set(currentSet);
        requestedCoarseTiles.forEach(tileId => newSet.add(tileId));
        logger.debug(`[h3DataStore] Marked ${requestedCoarseTiles.length} coarse tiles as requested. Total requested: ${newSet.size}`);
        return newSet;
    });
}

// --- Public Functions ---

// Renamed from handleZoomAndViewChange, removed zoom param
export function updateDataForView(bounds: LngLatBounds) {
    const currentTimer = get(_fetchDebounceTimer);
    if (currentTimer) {
        clearTimeout(currentTimer);
    }

    const newTimer = setTimeout(async () => {
        if (get(_activeFetchCount) >= MAX_CONCURRENT_BATCHES) {
            _fetchDebounceTimer.set(null);
            return;
        }

        // Get the currently selected target resolution from the store
        const targetDataResolution = get(selectedDataResolution);
        const previousDataResolution = get(_currentDataResolution);

        // Check if resolution changed
        if (previousDataResolution !== targetDataResolution) {
            logger.info(`[h3DataStore] Target data resolution changed to ${targetDataResolution}. Clearing cache.`);
            _h3CellsWithStats.set(new Map());
            _requestedTileIds.set(new Set()); 
            _currentDataResolution.set(targetDataResolution);
        }

        // Calculate buffered bounds
        const sw = bounds.getSouthWest();
        const ne = bounds.getNorthEast();
        const latRange = ne.lat - sw.lat;
        const lonRange = ne.lng - sw.lng; // Handle antimeridian
        const bufLat = latRange * BOUNDS_BUFFER_FACTOR / 2;
        const bufLon = lonRange * BOUNDS_BUFFER_FACTOR / 2;
        const minLatBuffered = Math.max(-90, sw.lat - bufLat);
        const minLonBuffered = sw.lng - bufLon;
        const maxLatBuffered = Math.min(90, ne.lat + bufLat);
        const maxLonBuffered = ne.lng + bufLon;

        // Determine required COARSE cells for the buffered bounds
        let requiredCoarseCells: string[] = [];
        try {
            const bufferedPolygon: Array<[number, number]> = [
                [minLatBuffered, minLonBuffered],
                [maxLatBuffered, minLonBuffered],
                [maxLatBuffered, maxLonBuffered],
                [minLatBuffered, maxLonBuffered]
            ];
            requiredCoarseCells = polygonToCells(bufferedPolygon, TILE_RESOLUTION);
        } catch (e: any) {
            logger.error('[h3DataStore] Error calculating required coarse H3 cells', { error: e.message });
            _fetchDebounceTimer.set(null);
            return;
        }

        if (requiredCoarseCells.length === 0) {
            _fetchDebounceTimer.set(null);
            return;
        }

        // Check which coarse tiles haven't been requested yet for the current target resolution
        const currentRequestedTiles = get(_requestedTileIds);
        const missingCoarseTiles = requiredCoarseCells.filter(cell => !currentRequestedTiles.has(cell));

        if (missingCoarseTiles.length === 0) {
             // logger.debug('[h3DataStore] All required coarse tiles already requested.');
            _fetchDebounceTimer.set(null);
            return;
        }

        // Use targetDataResolution read from the store
        logger.debug(`[h3DataStore] Required Coarse: ${requiredCoarseCells.length}, Missing: ${missingCoarseTiles.length}. Fetching for Res ${targetDataResolution}...`);

        // Batch the missing coarse tiles
        const batches: string[][] = [];
        for (let i = 0; i < missingCoarseTiles.length; i += MAX_BATCH_SIZE) {
            batches.push(missingCoarseTiles.slice(i, i + MAX_BATCH_SIZE));
        }

        // Concurrently fetch batches up to the limit
        const activeFetches = get(_activeFetchCount);
        const availableSlots = MAX_CONCURRENT_BATCHES - activeFetches;
        const batchesToFetch = batches.slice(0, availableSlots);

        if (batchesToFetch.length > 0) {
            // Pass the dynamically determined targetDataResolution
            const fetchPromises = batchesToFetch.map(batch => fetchFineDataForTiles(batch, targetDataResolution));
            
            const results = await Promise.allSettled(fetchPromises);
            
            results.forEach((result, index) => {
                const correspondingBatch = batchesToFetch[index];
                if (result.status === 'fulfilled' && result.value !== null) {
                    mergeFetchedData(result.value, correspondingBatch);
                } else { 
                    // Handle errors (don't mark batch as requested)
                    logger.error('[h3DataStore] Batch fetch failed or returned null', { 
                        reason: result.status === 'rejected' ? result.reason : 'API Error',
                        batch: correspondingBatch
                     });
                }
            });

            if (batches.length > availableSlots) {
                 // logger.debug(`[h3DataStore] Fetched ${availableSlots} batches. ${batches.length - availableSlots} remaining batches will be fetched on subsequent updates.`);
            }
        } else {
            // logger.debug('[h3DataStore] No available fetch slots, will retry on next update.');
        }

        _fetchDebounceTimer.set(null);

    }, DEBOUNCE_DELAY_MS);

    _fetchDebounceTimer.set(newTimer);
}

// --- Derived Stores (Read-Only) ---

export const isFetchingH3Data = derived(_isFetching, $isFetching => $isFetching);

export const filteredH3Cells = derived(
    [_h3CellsWithStats, selectedAngle],
    ([$h3CellsMap, $selectedAngle]) => {
        const cellsArray = Array.from($h3CellsMap.values());
        if (cellsArray.length === 0) return [];

        const filtered = cellsArray.map(cellData => {
            let binStats: H3StatBin | null = null;
            let binNameToUse: string | null = null;

            if ($selectedAngle === null) {
                // Center/All selected - Use the dedicated '0-360' bin if available
                 binNameToUse = '0-360'; // Check for pre-aggregated 'all directions' bin
            } else {
                // Determine closest discrete bin based on continuous angle
                const angle = ($selectedAngle + 360) % 360; // Ensure 0-360 range
                let discreteBinKey: keyof typeof DIRECTION_BINS = 'All'; // Default required by TS

                // Find the matching bin range name
                if (angle >= 337.5 || angle < 22.5) discreteBinKey = 'N';
                else if (angle >= 22.5 && angle < 67.5) discreteBinKey = 'NE';
                else if (angle >= 67.5 && angle < 112.5) discreteBinKey = 'E';
                else if (angle >= 112.5 && angle < 157.5) discreteBinKey = 'SE';
                else if (angle >= 157.5 && angle < 202.5) discreteBinKey = 'S';
                else if (angle >= 202.5 && angle < 247.5) discreteBinKey = 'SW';
                else if (angle >= 247.5 && angle < 292.5) discreteBinKey = 'W';
                else if (angle >= 292.5 && angle < 337.5) discreteBinKey = 'NW';

                // Get the actual bin name (e.g., '45-135') from the key ('NE')
                 if (discreteBinKey !== 'All') { // Check if a direction was matched
                     binNameToUse = DIRECTION_BINS[discreteBinKey];
                 } else {
                      binNameToUse = '0-360'; // Fallback (shouldn't happen with current logic)
                 }
            }

            // Fetch stats for the determined bin name
            if (binNameToUse && cellData.bins[binNameToUse]) {
                 binStats = cellData.bins[binNameToUse];
            } else if ($selectedAngle === null && !cellData.bins['0-360']) {
                // If 'All'/'0-360' is selected but doesn't exist, maybe try summing/averaging others?
                // For now, we just won't find stats.
                binStats = null;
            }

            // Include cell if stats were found for the determined bin
            if (binStats) {
                return {
                    h3Index: cellData.h3Index,
                    stats: binStats // Return the full stats object for this bin
                };
            }
            return null; // Exclude cell otherwise
        }).filter(item => item !== null) as FilteredH3Cell[]; // Type assertion

        // logger.debug(`[h3DataStore] Filtered H3 data recalculated. Count: ${filtered.length}`);
        return filtered;
    }
);

// Removed initial fetch logic based on viewStateStore

// Optional: Trigger initial fetch based on initial view state
// Needs careful handling to avoid running on server or multiple times
// Example (might need adjustment based on app structure):
// let initialFetchDone = false;
// viewStateStore.subscribe(viewState => {
//     if (!initialFetchDone && typeof window !== 'undefined' && viewState) {
//          updateMapCenter(viewState.latitude, viewState.longitude);
//          initialFetchDone = true;
//     }
// }); 