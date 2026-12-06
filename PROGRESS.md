# Implementation Progress

## Completed

- Separated the API, deterministic domain engine, persistence, per-junction runtime actors, and simulated controller.
- Added safety checks for legal phase transitions, conflicting greens, stale telemetry, emergency clearance, manual override expiry, and stale controller responses.
- Added atomic state/audit/event persistence, optimistic version checks, and restart recovery through fail-safe all-red.
- Improved the React operator console with an onboarding tour, live state, controller simulation controls, emergency controls, history filters, actionable errors, and a concurrent request test.
- Added regression coverage for scheduler/domain edge cases and concurrent telemetry submissions.
- Documented the architecture, scoring/state machine, crash recovery, assumptions, implementation status, and AI/tool usage in `README.md`.
- Added API request examples, a detailed endpoint-by-endpoint API reference, and an engine diagram.
- Added a Windows double-click launcher that installs dependencies if needed, builds the production app, starts the API/UI server, waits for health, and opens the browser.
- Added a browser-only Pages mode that reuses the deterministic domain engine, persists simulation state in browser local storage, and builds/publishes static files automatically from GitHub Actions.

## Verification

- `npm test`: 23 tests passed across 5 files, including browser simulator persistence, deduplication, and serialized event tests.
- `npm run build`: backend TypeScript and frontend production build passed.
- Production-mode smoke test: `/` and an SPA route returned the built UI; `/api/health` returned `ok`; unknown API routes returned JSON `404`.
- `npm audit --omit=dev`: no high or critical production advisories remain; two moderate transitive `glob`/`minimatch` advisories remain.
- `git diff --check` reports trailing whitespace in `backend/src/api/schemas.ts`; that file's whitespace-only change pre-dated this work and was left untouched.

## Remaining Work

- Expand restart integration and property-style testing.
- Add authentication/authorization, a production controller adapter, and shared locking before deployment or multi-instance operation.
- The GitHub Pages demo is browser-local and does not provide multi-device persistence, REST endpoints, or SQLite. Use the local launcher for the actual backend API.
