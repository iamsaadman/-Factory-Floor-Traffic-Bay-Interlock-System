# Production Deployment

The app is configured as one Render Node web service: it builds the React app, starts the Fastify API, and serves the built UI and API from the same origin. `render.yaml` sets the health check, automatic deploys from `main`, and SQLite data path.

## Deploy on Render

1. Push the repository to GitHub (the configured branch is `main`).
2. In Render, choose **New → Blueprint**, connect `iamsaadman/-Factory-Floor-Traffic-Bay-Interlock-System`, and apply the `render.yaml` configuration.
3. Wait for the build and deploy to finish. Render's service URL is the website URL; `/api/health` is its health check.
4. Each later push to `main` triggers a build and deploy automatically.

The Blueprint uses one web instance and a 1 GB persistent disk mounted at `/var/data`, with `DB_PATH=/var/data/interlock.db`. Render only supports persistent disks on paid services, so applying this Blueprint can incur hosting and disk charges. Review the current Render pricing before confirming service creation. The service is not created by this repository change; it requires access to the user's Render account.

## Run the production build locally

```sh
npm ci
npm run build
npm start
```

Open the URL printed/configured for the backend (default `http://localhost:3001`). The built frontend and `/api/*` endpoints share that origin. Set `PORT` and `DB_PATH` through the host environment; use a persistent filesystem path for `DB_PATH` in deployment.

## Operational boundaries

- The service must run exactly one instance with SQLite. The in-memory per-junction actor queue is not distributed locking; do not enable multiple instances.
- Render's persistent disk preserves the database between restarts/deploys, but it does not make the simulated controller physical or provide real machinery safety.
- The project has no authentication or authorization. Keep it a demo and do not expose it as an operational industrial controller.
