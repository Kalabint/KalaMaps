# KalaMaps Web Service

KalaMaps Web Service is the SvelteKit 2 frontend and Node.js API of KalaMaps, a Traccar add-on. It serves the map, statistics and trip-replay pages and the vector-tile and live-data endpoints behind them.

## Local Development

```bash
# install dependencies
npm install

# launch the dev server (auto-opens browser)
npm run dev -- --open
```

The application runs at `http://localhost:5173` (`https://localhost:5173` when `localhost-key.pem` and `localhost.pem` exist in this directory) and reloads on code changes.

## Building & Preview

```bash
# generate production assets
npm run build

# serve the built output locally
npm run preview
```

> Deploying outside the provided docker-compose stack? Ensure you build with the Node adapter (`@sveltejs/adapter-node`, already in `devDependencies`).

## Features

- Real-time vehicle tracking
- Interactive map interface
- User authentication and authorization
- Route history and reporting
- Mobile-responsive design

## Tech Stack

- **Frontend**: Svelte 5, TypeScript
- **Styling**: Tailwind CSS
- **Build Tool**: Vite
- **Testing**: Vitest, Testing Library
- **Linting**: ESLint, Prettier
- **Backend**: Node.js with SvelteKit API routes

## Prerequisites

- Node.js 26 (the version the image runs)
- npm 9+
- A running KalaMaps stack (`docker compose up -d` at the repository root) and a Traccar server

## Installation

1. Clone the repository:

   ```bash
   git clone https://github.com/Kalabint/KalaMaps.git
   cd KalaMaps/kalaMaps_webservice
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Configure the environment. There is one `.env`, at the repository root:
   ```bash
   cp ../.env.template ../.env
   # Edit ../.env with your settings
   ```

## Testing

Run unit tests:

```bash
npm test

# Run tests in watch mode
npm run test:unit
```

Shell integration tests live in `tests/shell/`; see [`tests/shell/README_SETUP.md`](tests/shell/README_SETUP.md).

## Linting and Formatting

```bash
# Check for linting errors
npm run lint

# Format code
npm run format
```

## Deployment

The repository root contains a full `docker-compose.yml` that spins up the KalaMaps services (PostGIS, the web service, and the Python loader, pruner and `future_position_stats` services). Traccar runs separately.

### Quick start

```bash
# from repo root
docker compose up -d
```

The web UI will be available on host port `27155`. For HTTPS, front it with your own reverse proxy (Traefik, nginx, Caddy); see the Deployment guide.

If you only need the web service without the supporting stack you can still run it standalone (`npm run build && npm run start`), but the recommended approach for production is the compose stack.

---

## Roadmap

Project status (completed / in progress / planned) and the code-cleanup plan live in the central docs; see [`docs/roadmap.md`](../docs/roadmap.md).

---

## Repository Layout

```
/
├── src/               # Application source
│   ├── lib/           # Reusable libraries & components
│   ├── routes/        # SvelteKit pages & API routes
│   └── server.ts      # Custom Node server entry
├── static/            # Public static assets
├── tests/             # Unit & integration tests
├── build/             # Production build output
└── package.json       # Scripts & dependencies
```

## NPM Scripts

```
npm run dev            # Start dev server
npm run build          # Build for production
npm run preview        # Preview production build
npm run start          # Run built server
npm run test           # Run tests
npm run lint           # Lint check
npm run format         # Format with Prettier
```

## License

This project is licensed under the **Apache License 2.0**. See the [LICENSE](../LICENSE) file for details.

## Support

For support, please open an issue in the repository.
