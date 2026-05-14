<script lang="ts">
    import type { Snippet } from 'svelte';

    let {
        panelOpen = false,
        scrollablePanel = false,
        header,
        panel,
        extras,
        bottom,
    }: {
        panelOpen?: boolean;
        scrollablePanel?: boolean;
        header: Snippet;
        panel?: Snippet;
        extras?: Snippet;
        bottom?: Snippet;
    } = $props();
</script>

<div
    class="sidebar ui-container"
    class:panel-open={panelOpen}
    style="--bar-max: 500px"
>
    <div class="sidebar-header">
        {@render header()}
    </div>

    {#if panelOpen && panel}
        <div class="panel-container" class:scrollable={scrollablePanel}>
            {@render panel()}
        </div>
    {/if}

    {#if extras}
        <div class="extras-slot">
            {@render extras()}
        </div>
    {/if}

    {#if bottom}
        <div class="bottom-slot">
            {@render bottom()}
        </div>
    {/if}
</div>

<style>
    .ui-container {
        z-index: 1000;
        position: absolute;
        top: 0; left: 0; right: 0; bottom: 0;
        display: flex;
        flex-direction: column;
        pointer-events: none;
    }

    .sidebar {
        pointer-events: none;
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        background: transparent;
        color: #eee;
    }

    @media (min-width: 1024px) {
        .sidebar {
            width: 400px;
            position: absolute;
            left: 40px;
            top: 30px;
            bottom: 30px;
            height: calc(100vh - 60px);
            border-radius: 12px;
            overflow: hidden;
        }
        .sidebar.panel-open {
            pointer-events: auto;
        }
        .sidebar .panel-container {
            width: 100%;
        }
        .sidebar .sidebar-header :global(.top-bar) {
            max-width: 100%;
        }
    }

    .sidebar-header {
        padding: 0;
        border-bottom: 1px solid #374151;
        background-color: #2a2a2a;
        pointer-events: auto;
        position: relative;
        flex-shrink: 0;
    }

    .sidebar-header :global(.top-bar) {
        background-color: #2a2a2a;
    }

    .panel-container {
        background-color: #1e1e1e;
        flex: 1 1 auto;
        pointer-events: auto;
        position: relative;
    }

    .bottom-slot {
        margin-top: auto;
        pointer-events: auto;
    }

    .extras-slot {
        pointer-events: auto;
    }

    .panel-container:not(.scrollable) {
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }

    .panel-container.scrollable {
        overflow-y: auto;
        padding: 12px 16px;
    }
</style>
