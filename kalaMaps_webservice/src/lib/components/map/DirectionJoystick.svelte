<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import { browser } from '$app/environment'; // Needed for window listener cleanup

    // Props
    export let selectedAngle: number | null = null; // Use two-way binding in parent: bind:selectedAngle

    // State
    let isDraggingDirection = false;
    let directionJoystickStartX = 0;
    let directionJoystickStartY = 0;
    let clampedJoystickDeltaX = 0; // Use this for visual transform
    let clampedJoystickDeltaY = 0;

    // Constants
    const MIN_DRAG_DISTANCE = 15; // Pixels - Threshold to select 'All'
    const MAX_KNOB_OFFSET = 20; // Max distance knob center can move (OuterRadius - KnobRadius)

    // Reactive state for visual knob transform
    $: joystickKnobTransform = `translate(${clampedJoystickDeltaX}px, ${clampedJoystickDeltaY}px)`;

    // Throttling state
    let directionUpdateTimeoutId: number | null = null;
    let canUpdateDirection = true; // Flag to control update frequency
    const DIRECTION_UPDATE_INTERVAL_MS = 50; // INCREASED: Sample rate (e.g., 50ms = 20 updates/sec)

    // --- Event Handlers ---
    function handleDirectionDragStart(e: MouseEvent | TouchEvent) {
        isDraggingDirection = true;
        const coords = e instanceof TouchEvent ? e.touches[0] : e;
        directionJoystickStartX = coords.clientX;
        directionJoystickStartY = coords.clientY;
        clampedJoystickDeltaX = 0;
        clampedJoystickDeltaY = 0;
        canUpdateDirection = true; // Reset throttle flag
        if (directionUpdateTimeoutId) clearTimeout(directionUpdateTimeoutId); // Clear any old timeout

        // Attach listeners to window
        window.addEventListener('mousemove', handleDirectionDragMove);
        window.addEventListener('mouseup', handleDirectionDragEnd);
        window.addEventListener('touchmove', handleDirectionDragMove, { passive: false });
        window.addEventListener('touchend', handleDirectionDragEnd);
    }

    function handleDirectionDragMove(e: MouseEvent | TouchEvent) {
        if (!isDraggingDirection) return;
        if (e instanceof TouchEvent) {
            e.preventDefault();
        }
        const coords = e instanceof TouchEvent ? e.touches[0] : e;
        // Calculate raw drag deltas based on cursor/touch position
        const rawDeltaX = coords.clientX - directionJoystickStartX;
        const rawDeltaY = coords.clientY - directionJoystickStartY;

        // Calculate distance for clamping visual knob
        const distance = Math.sqrt(rawDeltaX**2 + rawDeltaY**2);

        // Clamp visual knob position
        if (distance > MAX_KNOB_OFFSET) {
            const scale = MAX_KNOB_OFFSET / distance;
            clampedJoystickDeltaX = rawDeltaX * scale;
            clampedJoystickDeltaY = rawDeltaY * scale;
        } else {
            clampedJoystickDeltaX = rawDeltaX;
            clampedJoystickDeltaY = rawDeltaY;
        }

        // Throttle angle updates using RAW (unclamped) deltas
        if (canUpdateDirection) {
            canUpdateDirection = false;

            const rawDistance = Math.sqrt(rawDeltaX**2 + rawDeltaY**2);
            let currentAngle: number | null = null;

            if (rawDistance >= MIN_DRAG_DISTANCE) {
                // Calculate angle: 0 North, 90 East, 180 South, 270 West
                currentAngle = (Math.atan2(rawDeltaX, -rawDeltaY) * (180 / Math.PI) + 360) % 360;
            } // else currentAngle remains null

            // Update parent state only if angle/null state actually changed
            if (selectedAngle !== currentAngle) {
                 selectedAngle = currentAngle;
            }

            // Schedule next update
            directionUpdateTimeoutId = window.setTimeout(() => {
                canUpdateDirection = true;
                directionUpdateTimeoutId = null;
            }, DIRECTION_UPDATE_INTERVAL_MS);
        }
    }

    function handleDirectionDragEnd() {
        if (!isDraggingDirection) return;

        // Clear pending throttle timeout
        if (directionUpdateTimeoutId) {
            clearTimeout(directionUpdateTimeoutId);
            directionUpdateTimeoutId = null;
        }
        canUpdateDirection = true; // Allow immediate update next time

        // Calculate final angle based on last known clamped (approximated raw) deltas
        const finalRawDeltaX = clampedJoystickDeltaX;
        const finalRawDeltaY = clampedJoystickDeltaY;
        const distance = Math.sqrt(finalRawDeltaX**2 + finalRawDeltaY**2);
        let finalAngle: number | null = null;

         if (distance >= MIN_DRAG_DISTANCE) {
            finalAngle = (Math.atan2(finalRawDeltaX, -finalRawDeltaY) * (180 / Math.PI) + 360) % 360;
        } // else finalAngle remains null

        // Update parent state only if needed
        if (selectedAngle !== finalAngle) {
            selectedAngle = finalAngle;
        }

        // Reset state
        isDraggingDirection = false;
        clampedJoystickDeltaX = 0;
        clampedJoystickDeltaY = 0;
        directionJoystickStartX = 0;
        directionJoystickStartY = 0;

        // Remove listeners (conditionally in onDestroy)
    }

    // Cleanup listeners and timeout on component destroy
    onDestroy(() => {
        if (browser) {
            window.removeEventListener('mousemove', handleDirectionDragMove);
            window.removeEventListener('mouseup', handleDirectionDragEnd);
            window.removeEventListener('touchmove', handleDirectionDragMove);
            window.removeEventListener('touchend', handleDirectionDragEnd);
            if (directionUpdateTimeoutId) {
                clearTimeout(directionUpdateTimeoutId);
            }
        }
    });

</script>

<div class="joystick-direction-selector"
     on:mousedown={handleDirectionDragStart}
     on:touchstart|preventDefault={handleDirectionDragStart}
>
    <div class="joystick-knob" style:transform={joystickKnobTransform}>
        🕹️ <!-- Or an icon -->
    </div>
</div>

<style>
    .joystick-direction-selector {
        position: absolute;
        bottom: 20px; /* Adjust as needed */
        left: 50%;
        transform: translateX(-50%);
        width: 80px; /* Example size */
        height: 80px;
        background: rgba(200, 200, 200, 0.7);
        border-radius: 50%; /* Make it circular */
        border: 2px solid rgba(0, 0, 0, 0.5);
        cursor: grab;
        display: flex;
        justify-content: center;
        align-items: center;
        z-index: 15;
        user-select: none;
        -webkit-user-drag: none;
    }
    .joystick-direction-selector:active {
        cursor: grabbing;
        background: rgba(180, 180, 180, 0.8);
    }

    .joystick-knob {
        width: 40px; /* Smaller knob */
        height: 40px;
        background: rgba(100, 100, 100, 0.8);
        border-radius: 50%;
        display: flex;
        justify-content: center;
        align-items: center;
        font-size: 20px;
        pointer-events: none;
    }
</style> 