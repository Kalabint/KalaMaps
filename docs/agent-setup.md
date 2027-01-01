---
title: Setup by an AI assistant
nav_order: 3
---

# Setup by an AI assistant

Follow [Installation](installation.md) up to the first login. This page holds only what is different for an assistant.

**Ask first:**

- Will the map be opened from outside? `KM_TRUSTED_PROXIES` then needs the address of the reverse proxy ([why](deployment.md#request-identity-behind-a-proxy)).
- Is there an OSRM server for directions? Its address goes into `PUBLIC_OSRM_BASE_URL`.

**Leave to the user:**

- Everything after the first login: connecting Traccar, adding phones, what to load. It takes their login and their Traccar token, which do not belong in a chat, and an access key cannot write.
- Deleting `postgis/data`, also when the database refuses the password. It can hold history that Traccar no longer has.

Afterwards an [access key](api.md) lets you read their drives, positions and statistics over HTTP or MCP.
