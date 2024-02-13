import { isAuthenticated, sessionData, deviceData } from "../store.js";
import { initDeckGLView } from "./init.js";

// Function to fetch device data
function fetchDeviceData() {
    return fetch('https://trc.example.com/api/devices', {
        credentials: 'include' // Ensures cookies are included in the request
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Failed to fetch device data');
        }
        return response.json(); // Parse JSON response
    })
    .then(data => {
        deviceData.set(data); // Update deviceData with the fetched data
    });
}

// Updated authenticate function
function authenticate(username, password) {
    // if no username or password is provided, use cookies to check if the user is already authenticated
    if (!username || !password) {
        return verify_session();
    }
    return fetch('https://trc.example.com/api/session', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'email=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password),
        credentials: 'include'
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Authentication failed');
        }
        const contentType = response.headers.get('Content-Type');
        if (!contentType || !contentType.includes('application/json')) {
            throw new Error('Received non-JSON response');
        }
        return response.json();
    })
    .then(data => {
        console.log("Authentication successful", data);
        isAuthenticated.set(true);
        sessionData.set(data);
        // Update the view state with the new session data
        initDeckGLView();
        // Fetch device data after successful authentication
        return fetchDeviceData();
    })
    .catch(error => {
        console.error("Error during authentication:", error.message);
        isAuthenticated.set(false);
    });
}


function verify_session() {
    return fetch('https://trc.example.com/api/session', {
        method: 'GET',
        credentials: 'include'
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Session verification failed');
        }
        console.log("Session is valid");
        isAuthenticated.set(true);
        // Assuming response.json() will correctly parse the JSON response
        return response.json(); 
    })
    .then(data => {
        // Fetch device data after successful session verification
        console.log("Hey, i know you!", sessionData);
        sessionData.set(data);
        // Update the view state with the new session data
        initDeckGLView();
        return fetchDeviceData();
    })
    .catch(error => {
        console.error('Session verification error:', error);
        isAuthenticated.set(false);
    });
}


function logout() {
    return fetch('https://trc.example.com/api/session', {
        method: 'DELETE',
        credentials: 'include'  // Ensures cookies are included in the request
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Logout failed');
            // Optionally, you can handle specific logout failures here
        }
        else {
            console.log("Logout successful");
            isAuthenticated.set(false);
            // Perform any additional cleanup or state reset as needed
        }
    })
    .catch(error => {
        console.error('Logout error:', error);
        isAuthenticated.set(false);
        // Handle any errors that occur during the logout process
    });
}

export { authenticate, verify_session, logout };
