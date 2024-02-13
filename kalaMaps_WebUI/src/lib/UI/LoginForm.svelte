<script>

import { onMount } from "svelte";
import { isAuthenticated, sessionData } from '../store.js';
import { authenticate } from '../script/verifyCredentials.js';



let email = "";
let password = "";
let isLoading = false;
let isSuccess = false;
let errors = {};

  
onMount(() => {
    authenticate().then(isValid => {
        if (isValid) {
            console.log("User session is still active.");
        } else {
            console.log("User session has expired or is invalid.");
        }
    });
});


const handleSubmit = async () => {
    errors = {};
    if (!email) errors.email = "Field should not be empty";
    if (!password) errors.password = "Field should not be empty";

    if (Object.keys(errors).length === 0) {
        isLoading = true;
        try {
            const response = await authenticate(email, password); // Ensure this returns necessary data
            if (response.sessionData && response.sessionData.id) {
                isAuthenticated.set(true);
                sessionData.set(response.sessionData);
                // If manually handling tokens (not recommended):
                // sessionToken.set(response.token);
                // Optionally set cookies here if needed and not set by server
                console.log(response.sessionData);
            } else {
                throw new Error('Authentication failed - No user data returned');
            }
        } catch (error) {
            errors.server = error.message;
        } finally {
            isLoading = false;
        }
    }
};


  </script>
  
  <style>
     form {
      background: #fff;
      padding: 50px;
      width: 250px;
      height: 400px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      box-shadow: 0px 20px 14px 8px rgba(0, 0, 0, 0.58);
      position: fixed; /* or 'absolute' if you prefer */
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
    }

  
    label {
      margin: 10px 0;
      align-self: flex-start;
      font-weight: 500;
    }
  
    input {
      border: none;
      border-bottom: 1px solid #ccc;
      margin-bottom: 20px;
      transition: all 300ms ease-in-out;
      width: 100%;
    }
  
    input:focus {
      outline: 0;
      border-bottom: 1px solid #666;
    }
  
    button {
      margin-top: 20px;
      background: black;
      color: white;
      padding: 10px 0;
      width: 200px;
      border-radius: 25px;
      text-transform: uppercase;
      font-weight: bold;
      cursor: pointer;
      transition: all 300ms ease-in-out;
    }
  
    button:hover {
      transform: translateY(-2.5px);
      box-shadow: 0px 1px 10px 0px rgba(0, 0, 0, 0.58);
    }
  
    h1 {
      margin: 10px 20px 30px 20px;
      font-size: 40px;
    }
  
    .errors {
      list-style-type: none;
      padding: 10px;
      margin: 0;
      border: 2px solid #be6283;
      color: #be6283;
      background: rgba(190, 98, 131, 0.3);
    }
  
    .success {
      font-size: 24px;
      text-align: center;
    }
  </style>
  
  <form on:submit|preventDefault={handleSubmit}>
    {#if isSuccess}
      <div class="success">
        🔓
        <br />
        You've been successfully logged in...
      </div>
    {:else}
      <h1>👤</h1>
  
      <label>Email</label>
      <input name="email" placeholder="Username" bind:value={email} />
  
      <label>Password</label>
      <input name="password" type="password" bind:value={password} />
  
      <button type="submit">
        {#if isLoading}Logging in...{:else}Log in 🔒{/if}
      </button>
  
      {#if Object.keys(errors).length > 0}
        <ul class="errors">
          {#each Object.keys(errors) as field}
            <li>{field}: {errors[field]}</li>
          {/each}
        </ul>
      {/if}
    {/if}
  </form>