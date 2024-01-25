<!-- BurgerMenu.svelte -->
<script>
    let isMenuOpen = false;

    function toggleMenu() {
        isMenuOpen = !isMenuOpen;
    }

    function closeMenu() {
        isMenuOpen = false;
    }
</script>

<style>
    /* Add styles for burger menu */
    .burger-menu {
        position: fixed;
        top: 0;
        left: -300px; /* Start with the menu off-screen */
        width: 250px;
        height: 100%;
        background-color: #333;
        color: white;
        transition: left 0.3s ease; /* Animation for swinging in */
        z-index: 2; /* Ensure the sidebar is above other content */
    }

    .menu-button {
        background-color: transparent;
        border: none;
        color: white;
        font-size: 24px;
        cursor: pointer;
        z-index: 3; /* Make sure the button is above the sidebar */
    }

    .close-button {
        position: absolute;
        top: 10px;
        right: 10px;
        cursor: pointer;
    }
</style>

<div class="burger-menu" style="left: {isMenuOpen ? 0 : -300}px;">
    <!-- Add a close button inside the sidebar -->
    <button class="close-button" on:click={closeMenu}>&times;</button>
    <!-- Add menu content here -->
</div>

<button class="menu-button" on:click={toggleMenu}>
    &#9776; <!-- The hamburger icon -->
</button>
