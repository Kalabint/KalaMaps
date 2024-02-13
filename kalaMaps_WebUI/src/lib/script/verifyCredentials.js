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

export { authenticate };
