import { writable, derived, get } from 'svelte/store';
import { viewStateStore } from '$lib/stores/viewState'; // Assuming viewStateStore exists
import { logger } from '$lib/logger';

// --- Configuration ---
const FETCH_RADIUS_KM = 10; // Radius around center to fetch cells for
const H3_RESOLUTION = 11; // Resolution to fetch/display
const FETCH_THRESHOLD_KM = FETCH_RADIUS_KM / 3; // Re-fetch if map center moves more than this distance
const DEBOUNCE_DELAY_MS = 500; // Debounce fetching calls
const DIRECTION_BINS = { // Keep this mapping for filtering logic
    'All': null,
    'N'    : '0-90',
    'NE'   : '45-135',
    'E'    : '90-180',
    'SE'   : '135-225',
    'S'    : '180-270',
    'SW'   : '225-315',
    'W'    : '270-360',
    'NW'   : '315-45'
};

// --- Types ---
interface H3StatBin {
    num_points: number;
    average_speed: number | null;
    // Add other stats if needed later (e.g., std_dev_speed)
    [key: string]: number | null; // Allow accessing stats dynamically
}
interface H3CellWithBins {
    h3Index: string;
    bins: Record<string, H3StatBin>;
}
interface FilteredH3Cell {
     h3Index: string;
     stats: H3StatBin; // Include the full stats for the selected bin
}


// --- Internal State Stores ---
const _h3CellsWithStats = writable<Map<string, H3CellWithBins>>(new Map());
const _isFetching = writable<boolean>(false);
const _lastFetchedCoords = writable<{ lat: number; lon: number } | null>(null);
const _fetchDebounceTimer = writable<number | null>(null);

// --- Publicly Writable Stores ---
export const selectedAngle = writable<number | null>(null); // Angle from joystick (null means 'All')

// --- Internal Helper Functions ---

function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const toRadians = (degrees: number): number => degrees * (Math.PI / 180);
    const R = 6371; // Radius of Earth in kilometers
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    lat1 = toRadians(lat1);
    lat2 = toRadians(lat2);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

async function fetchCellsFromServer(lat: number, lon: number): Promise<H3CellWithBins[] | null> {
    _isFetching.set(true);
    logger.debug('[h3DataStore] Fetching H3 cells with stats', { lat, lon, radius: FETCH_RADIUS_KM, res: H3_RESOLUTION });

    try {
        const apiUrl = `/api/cells_in_radius?lat=${lat}&lon=${lon}&radius_km=${FETCH_RADIUS_KM}&resolution=${H3_RESOLUTION}`;
        const response = await fetch(apiUrl);

        if (!response.ok) {
            logger.error(`[h3DataStore] Error fetching H3 cells: ${response.status} ${response.statusText}`, { url: apiUrl });
            return null; // Return null on error
        }

        const result = await response.json();
        if (result && Array.isArray(result.cells)) {
            logger.debug('[h3DataStore] Successfully fetched H3 cells', { count: result.count });
            return result.cells as H3CellWithBins[];
        } else {
            logger.warn('[h3DataStore] Received invalid data structure from /cells_in_radius', { result });
            return null;
        }
    } catch (error: any) {
        logger.error('[h3DataStore] Error during fetchCellsFromServer', { message: error.message });
        return null;
    } finally {
        _isFetching.set(false);
    }
}

function mergeFetchedData(fetchedCells: H3CellWithBins[]) {
    _h3CellsWithStats.update(currentMap => {
        const newMap = new Map(currentMap); // Clone current map
        fetchedCells.forEach(newCellData => {
            const existingCell = newMap.get(newCellData.h3Index);
            if (existingCell) {
                // Merge bins if h3Index exists
                existingCell.bins = { ...existingCell.bins, ...newCellData.bins };
            } else {
                // Add new h3Index with its bins
                newMap.set(newCellData.h3Index, newCellData);
            }
        });
        logger.debug(`[h3DataStore] Merged H3 data. New total unique cells: ${newMap.size}`);
        return newMap;
    });
}

// --- Public Functions ---

/**
 * Updates the target center for H3 data fetching, debouncing the actual fetch call.
 */
export function updateMapCenter(lat: number, lon: number) {
    // Clear existing debounce timer
    const currentTimer = get(_fetchDebounceTimer);
    if (currentTimer) {
        clearTimeout(currentTimer);
    }

    // Set a new timer
    const newTimer = window.setTimeout(async () => {
        const lastCoords = get(_lastFetchedCoords);
        const currentlyFetching = get(_isFetching);

        if (currentlyFetching) {
             logger.debug('[h3DataStore] Debounced fetch skipped: Already fetching.');
             return;
        }

        // Check if map center has moved enough since last fetch completion
        if (lastCoords !== null) {
            const distanceMoved = haversine(lastCoords.lat, lastCoords.lon, lat, lon);
            if (distanceMoved < FETCH_THRESHOLD_KM) {
                // logger.debug('[h3DataStore] Debounced fetch skipped: Map center hasn't moved enough.', { distanceMoved, threshold: FETCH_THRESHOLD_KM });
                return; // Not moved enough, don't fetch
            }
        }

        // Perform the fetch
        const fetchedCells = await fetchCellsFromServer(lat, lon);
        if (fetchedCells) {
            mergeFetchedData(fetchedCells);
            _lastFetchedCoords.set({ lat, lon }); // Update last fetched coords only on successful fetch and merge
        }
         _fetchDebounceTimer.set(null); // Clear timer ref after execution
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