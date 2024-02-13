import { isAuthenticated } from "../store";
function authenticate(username, password) {
    return fetch('https://trc.example.com/api/session', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'email=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password),
        credentials: 'include'  // Ensures cookies are included in the request
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Authentication failed');
            isAuthenticated.set(false);
            return false;
        }
        else {
            console.log("Authentication successful");
            isAuthenticated.set(true);
            return response.json();  // Assuming the response includes user data or authentication status
        }
    });
}

function verify_session() {
    return fetch('https://trc.example.com/api/session', {
        method: 'GET',
        credentials: 'include'  // Ensures cookies are included in the request
    })
    .then(response => {
        if (!response.ok) {
            throw new Error('Session verification failed');
            isAuthenticated.set(false);
            return false;
        }
        else {
            console.log("Session is valid");
            isAuthenticated.set(true);
            return response.json();  // Assuming the endpoint returns some session data or simply a success status
        }
    })
    .catch(error => {
        console.error('Session verification error:', error);
        isAuthenticated.set(false);
        return false;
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
