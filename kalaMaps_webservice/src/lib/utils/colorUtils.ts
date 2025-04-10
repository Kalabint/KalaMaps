import getSpeedColor from '$lib/utils/colors'; // Assuming this path is correct

// Pre-compute colors - Now done inside the function or passed in
// const speedColors = Array.from({ length: 51 }, (_, i) => {
//     const speed = i * 4;
//     return getSpeedColor(speed * 1.85, 0, 200);
// });

// Helper to parse hex (#RRGGBB) or rgb (rgb(R, G, B)) color strings
function parseColorString(colorStr: string): [number, number, number] | null {
    let match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(colorStr);
    if (match) {
        return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
    }
    match = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(colorStr);
    if (match) {
        const r = parseInt(match[1], 10); const g = parseInt(match[2], 10); const b = parseInt(match[3], 10);
        if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return [r, g, b];
    }
    return null;
}

// Generates the lookup function expected by DeckGLOverlay
export function createSpeedColorLookup(): (speed: number | undefined | null) => [number, number, number, number] {
    // Precompute colors inside the function that creates the lookup
    const speedColors = Array.from({ length: 51 }, (_, i) => {
        const speed = i * 4;
        // Assuming getSpeedColor returns a string like hex or rgb()
        return getSpeedColor(speed * 1.85, 0, 200);
    });

    // Return the actual lookup function
    return (speed: number | undefined | null): [number, number, number, number] => {
        const defaultColorRgb: [number, number, number, number] = [0, 124, 191, 204]; // Default blue
        if (speed === undefined || speed === null) return defaultColorRgb;
        
        // Clamp speed to valid index range 0-50
        const index = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
        const colorString = speedColors[index];

        if (typeof colorString !== 'string') {
            console.warn('getSpeedColor did not return a string, using default.');
            return defaultColorRgb;
        }

        const rgb = parseColorString(colorString);
        if (!rgb) {
            console.warn(`Failed to parse color string: ${colorString}, using default.`);
            return defaultColorRgb;
        }

        return [rgb[0], rgb[1], rgb[2], 204]; // Add alpha (80% opacity)
    };
} 