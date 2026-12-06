# Factory Floor Traffic & Bay Interlock System

A simulation of an industrial junction controller for forklifts, employee vehicles, delivery trucks, and emergency vehicles. It demonstrates event-driven scheduling, safety invariants, persistence, controller acknowledgements, and an operator console. This is an assessment/demo system: it is **not certified or suitable for controlling real machinery or safety-critical traffic**.

## Run the app

On Windows, install Node.js 20+ once, then double-click [`Start-Interlock.bat`](./Start-Interlock.bat). It installs dependencies if needed, builds the production frontend/backend, starts the server, waits for its health check, and opens the complete app in your browser. Keep the server window open while using the app.

The app and API are served together at <http://localhost:3001>. To stop it, close the server window.

For development and verification only:
```powershell
npm ci
npm run dev
npm test
npm run build
```

The production server can also be started manually with `npm start` after `npm run build`. The same-origin API reference is in [`docs/API.md`](docs/API.md).

## Hosted deployment (GitHub Pages + Render)

The GitHub Pages URL serves the React frontend; Render runs the Fastify API and persistent SQLite database. GitHub Actions builds and publishes the frontend on each push to `main`. You do not need to run npm commands locally to deploy. GitHub Pages cannot run the API itself.

### 1. Deploy the API on Render

1. In Render, create or update a Blueprint from this repository. The checked-in [`render.yaml`](render.yaml) configures the Node service, SQLite disk, environment, and `/api/health` check.
2. Wait for the service to deploy and for `https://factory-floor-interlock.onrender.com/api/health` to return `{"status":"ok"}`. If Render assigns a different service URL, set the GitHub Actions variable `VITE_API_BASE_URL` to that URL.

### 2. Deploy the frontend on GitHub Pages

1. In the GitHub repository, open **Settings → Pages** and choose **GitHub Actions** as the build and deployment source.
2. If the Render URL differs from `https://factory-floor-interlock.onrender.com`, open **Settings → Secrets and variables → Actions → Variables** and create `VITE_API_BASE_URL` with the Render origin (no trailing slash or `/api` path). The workflow defaults to the Render URL above when no variable is set.
3. Run **Deploy frontend to GitHub Pages** from the Actions tab, or push a change to `main`. The workflow builds the app with the project Pages path and deploys `frontend/dist`.
4. Visit <https://iamsaadman.github.io/-Factory-Floor-Traffic-Bay-Interlock-System/>. The dashboard's REST calls and live event stream use the Render API.

If the frontend reports a network/CORS error, verify the Render health URL and, if overridden, the GitHub Actions variable. Changing `VITE_API_BASE_URL` requires a new Pages build. The API is unauthenticated and is intended only for this assessment/demo; do not expose it to sensitive or safety-critical traffic.

Environment variables (optional):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | Backend listen port |
| `DB_PATH` | `./data/interlock.db` | SQLite database file; use a persistent volume path when deployed |
| `LOG_LEVEL` | `info` | Fastify log level |
| `CORS_ORIGINS` | `http://localhost:5173,https://iamsaadman.github.io` | Comma-separated allowed browser origins |

## Project Structure

| Path | Responsibility |
|---|---|
| `backend/src/api` | Fastify routes, request validation, REST and SSE transport |
| `backend/src/domain` | Pure state model, safety invariants, scheduling, telemetry and arbitration |
| `backend/src/persistence` | SQLite schema and repositories |
| `backend/src/runtime` | Junction actors, timers, effect execution and restart recovery |
| `backend/src/controller` | Controller adapter interface and simulator |
| `backend/tests` | Domain, API, and persistence tests |
| `frontend/src` | React operator console, API client, and live query state |
| `docs` | API reference, REST Client examples, Postman collection, and engine diagram |

## Full-Stack Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite 5, TanStack Query, CSS |
| Backend/API | Node.js 20+, TypeScript, Fastify 5, Zod 4 |
| Persistence | SQLite via `better-sqlite3`, WAL, transactional repositories |
| Live updates | REST plus Server-Sent Events, with frontend polling |
| Tests | Vitest unit, API, and persistence suites |
| Runtime | One Node process serves the built frontend and Fastify API |

## 1. Architecture and Concurrency Strategy

The implementation separates HTTP transport, a framework-independent domain engine, persistence, and a simulated controller adapter:

- **Transport — `backend/src/api`:** Fastify validates REST payloads and translates them into domain inputs. It does not write signal states directly.
- **Domain — `backend/src/domain`:** `step(state, input, now, config)` is deterministic and independent of Fastify, SQLite, timers, and browser code. It returns a next state, an outcome, and effects such as controller commands, audit entries, and scheduled ticks.
- **Persistence — `backend/src/persistence`:** SQLite stores junction configuration, versioned serialized state, processed telemetry event IDs, and the audit log. WAL and foreign-key enforcement are enabled.
- **Runtime — `backend/src/runtime`:** A per-junction actor serializes inputs. `TimerScheduler` queues non-blocking timeouts and safety ticks; no HTTP handler sleeps while waiting for a phase.
- **Controller — `backend/src/controller`:** `SimulatedController` models normal, delayed, offline, and negative acknowledgements.
- **Frontend — `frontend/src`:** React Query loads state/history and invalidates affected data after commands. Server-Sent Events update the live intersection without a page reload.

For each actor input, the runtime loads the latest version, calculates the domain step, then commits the state change, audit effects, and processed telemetry event in one SQLite transaction. State updates use an expected-version check (compare-and-swap); a concurrency conflict is retried once. Effects are executed after commit, so controller I/O does not hold the database transaction open. Inputs to the same junction are serialized by its actor promise chain.

The actor queue and timer registry are **in-process**. This prevents races within the single backend process; it is not a distributed lock and does not make multiple backend instances safe to run against the same database. Multi-instance operation needs a shared coordination/locking strategy.

The engine keeps `desiredSignals` separate from `actualSignals`. Only a matching positive ACK copies the desired signals to actual signals. A NACK, OFFLINE response, or acknowledgement timeout moves the junction into `DEGRADED` / `FAIL_SAFE_RED` and requests all-red. A software request for red cannot prove a physical controller or lamp actually reached red.

```mermaid
flowchart LR
  API[REST transport] --> Actor[Per-junction actor]
  Actor --> Domain[Pure domain step]
  Actor --> DB[(SQLite transaction)]
  Actor --> Effects[Controller and timer effects]
  Effects --> Actor
```

For example, if a Truck arrival, Emergency arrival, and Manual request arrive five milliseconds apart, the actor applies them one at a time in queue order. Each later input loads the committed version produced by the previous one; any stale database version fails its compare-and-swap instead of overwriting newer state. Timer ticks and controller acknowledgements enter through the same queue, so they cannot mutate a junction concurrently outside the actor.

## 2. Scheduling and State Machine

### Signal phases and timing

| Current phase | Next phase | Default duration |
|---|---|---:|
| `GREEN_NS` | `YELLOW_NS` | 5,000 ms |
| `GREEN_EW` | `YELLOW_EW` | 5,000 ms |
| `YELLOW_NS` / `YELLOW_EW` | `ALL_RED` | 2,000 ms |
| `ALL_RED` | `GREEN_NS` or `GREEN_EW` | Green timing policy |
| Any phase after controller failure | `FAIL_SAFE_RED` | Recovery required |

Direct conflicting-green transitions are forbidden. The invariant checker ensures neither desired nor actual signals contain a green on both the NS and EW axes. Normal phase changes use the clearance sequence **GREEN → YELLOW → ALL_RED → GREEN**. Default minimum green is 10,000 ms and maximum green is 60,000 ms. Timers enqueue `TICK` events rather than blocking requests.

At an automatic `ALL_RED` decision, the engine compares the scores for the north/south (NS) and east/west (EW) axes. For each axis:

```text
score = sum(vehicle priority weights)
      + 2 * queue size
      + 0.5 * maximum wait in seconds
      + (50 if maximum wait is greater than 60 seconds, otherwise 0)
```

Vehicle weights are Emergency 100, Truck 5, Forklift 3, and Employee Vehicle 1. Queue size is the number of present vehicles on that axis; wait is measured from the server-recorded arrival time. Equal scores choose the axis with the oldest waiting vehicle, then NS if still tied. Minimum green is respected; at the maximum green deadline, the engine transitions to yellow and considers the opposite axis when it has waiting vehicles.

When the scheduler selects the already-active axis at the automatic maximum-green decision, that green is extended and audited rather than needlessly cycling through yellow and all-red.

```mermaid
stateDiagram-v2
  [*] --> ALL_RED
  ALL_RED --> GREEN_NS
  ALL_RED --> GREEN_EW
  GREEN_NS --> YELLOW_NS
  GREEN_EW --> YELLOW_EW
  YELLOW_NS --> ALL_RED
  YELLOW_EW --> ALL_RED
  GREEN_NS --> FAIL_SAFE_RED: NACK / OFFLINE / timeout / restart
  GREEN_EW --> FAIL_SAFE_RED: NACK / OFFLINE / timeout / restart
  YELLOW_NS --> FAIL_SAFE_RED: controller fault
  YELLOW_EW --> FAIL_SAFE_RED: controller fault
  ALL_RED --> FAIL_SAFE_RED: controller fault
  FAIL_SAFE_RED --> ALL_RED: recovery ACK
```

### Emergency and manual arbitration

- An accepted emergency arrival changes the mode to `EMERGENCY` and prioritizes its axis. If a green is active on the other axis, the engine first requests yellow; if already in yellow or all-red, it waits for the remaining configured clearance interval. If the emergency axis is already green, its green is extended. A second emergency on a conflicting axis waits until the first emergency axis clears and has met minimum green, then is served through yellow and all-red.
- A manual request is an **intent**, not a raw signal write. It is rejected during yellow/all-red clearance, in degraded mode, or while emergency mode is active. When a different axis is requested from green, the engine requests yellow before the new green.
- Manual duration defaults to 60 seconds and is capped at 300 seconds. Expiration returns to automatic mode through yellow and all-red clearance. Returning to automatic during green requests yellow first; during an existing clearance phase it cancels the manual target and lets the safe clearance complete.
- Inputs are serialized per junction. There is no operator identity, role-based arbitration, or separate command priority policy; the state machine’s current phase/mode determines whether a request is accepted.

## 3. Crash Recovery Protocol

SQLite persists junction configuration, the full serialized junction state (including vehicles, queues-as-derived-from-vehicles, mode, phase, desired/actual signals and pending command metadata), processed event IDs, and audit history. State, audit effects, and telemetry deduplication are committed atomically. The audit table has database triggers that reject updates and deletes.

Timers and controller state are not trusted as durable across process restarts. On startup, each persisted junction is loaded and receives `RECOVER_FROM_RESTART`:

1. The engine marks the junction `DEGRADED` in `FAIL_SAFE_RED`, preserves the last observed actual signals for display, and requests all-red from the controller.
2. The runtime starts a fresh acknowledgement timeout and safety ticks; old in-memory timers are not resumed.
3. Only a positive ACK for the current recovery command marks the controller online and starts a fresh all-red interval before normal scheduling resumes. NACK, OFFLINE, or timeout leaves recovery in the degraded fail-safe flow.

If the process stops mid-transaction, SQLite rolls the transaction back, avoiding a partial state/audit/event commit. If it stops after commit but before the controller effect is delivered, startup recovery still requests all-red; the physical controller’s actual state remains untrusted until confirmed. This is a basic single-process recovery protocol, not a guarantee of physical safety.

Typical crash points are handled conservatively:

- **During `GREEN`:** the saved actual signals are not treated as current; startup enters degraded fail-safe red and requests controller confirmation.
- **During `YELLOW` or `ALL_RED`:** the old timer is discarded. Recovery obtains an all-red ACK, then starts a fresh all-red interval before scheduling green.
- **During a database transaction:** SQLite commits all state/audit/event writes or rolls them all back.
- **After commit but before an effect:** startup recovery reissues the all-red request; it does not assume the previous controller command was delivered.

## 4. Assumptions, Questions and Requirement Issues

- **Directions:** Only the NS and EW opposing axes are modeled. Turning movements, pedestrians, multiple lanes, and inter-junction coordination are out of scope.
- **Vehicle classes:** AGVs are not a separate type in the API and would need to be represented/mapped to the existing Forklift class. The listed classes are Emergency, Truck, Forklift, and Employee Vehicle.
- **Telemetry time and ordering:** `timestamp` is required by the API but scheduling wait uses server receipt time, avoiding reliance on unsynchronized client clocks. `sequence_no` is tracked per vehicle; stale arrival and clear events are ignored and audited. Clear-before-arrival events create bounded tombstones (up to 1,000) so late arrivals are ignored.
- **Event idempotency:** `event_id` is unique in the processed-events table and duplicate submissions return a duplicate result. The API accepts an omitted event `type` as `VEHICLE_ARRIVED` for compatibility.
- **Emergency policy:** Emergency vehicles preempt normal/manual scheduling; a manual override can be suspended and restored if it has not expired. The active emergency axis is served first; conflicting emergency traffic waits for safe clearance.
- **Controller response correlation:** ACK, NACK, and OFFLINE are all checked against the current pending command ID. Late responses for an old or timed-out command are audited and ignored.
- **Manual conflict policy:** The actor provides ordering, and the domain accepts or rejects each command based on the live phase/mode. There is no user identity, authorization, command coalescing, or operator-priority model.
- **Audit filters:** The history API and console support event type, direction, mode, date range, and pagination.
- **Stress test:** The console sends four unique telemetry/command requests plus a duplicate event concurrently. A manual request can be rejected by the current safety mode; individual response status and reason are shown rather than treating that rejection as a transport failure.
- **Deployment:** GitHub Actions deploys the frontend to Pages and the Render Blueprint provisions the API and SQLite disk. The Render service and GitHub Pages Actions source must be activated in the account. There is no authentication/authorization, production controller adapter, MQTT transport, or multi-process locking. This implementation is for assessment/demo use only.

## 5. Implementation Status and Next Steps

| Assessment area | Status | Notes |
|---|---|---|
| Architecture separation | Complete | REST, pure domain, SQLite persistence, runtime actors, simulated controller |
| Safety invariants | Implemented for modeled axes | Conflicting greens and legal phase changes are checked on every domain step; safe clearance and fail-safe fallback are covered by tests |
| Telemetry ingestion | Implemented for modeled events | Schema validation, event-ID deduplication, monotonic per-vehicle sequence handling, bounded tombstones, audit of stale events, and derived non-negative queues |
| Scheduling | Implemented for modeled axes | Deterministic score, minimum/maximum green, same-axis extension, wait tie-break, starvation bonus, non-blocking timers |
| Emergency/manual arbitration | Implemented for modeled cases | Emergency clearance and first-axis arbitration, manual suspension/restoration and expiry, stale controller response rejection |
| Concurrency | Complete for one process | Per-junction actor serialization, SQLite transaction, optimistic version check and one retry; no distributed coordination |
| Persistence/recovery | Basic implementation | SQLite state/audit persistence and startup all-red recovery; physical controller state is not independently verifiable |
| REST/controller APIs | Implemented | Junction management, telemetry, commands, history filters, ACK and simulated controller behavior routes |
| Operator console | Implemented for assessment demo | Live view, SSE plus polling, simulator, per-direction emergency controls, junction creation, controller behavior/ACK controls, audit filters, retries, and onboarding tour |
| Assessment-specific UI | Implemented | One-click five-request concurrent stress test reports each response |
| Automated tests | Partial | Domain, API, and persistence suites include focused safety and 50-event actor-concurrency tests; expand property-style and restart-integration coverage |

Recommended next steps, in safety-first order:

1. Add seeded property-style tests and full restart integration coverage for every phase and controller failure mode.
2. Resolve remaining hardening questions around physical controller confirmation and idempotent command delivery.
3. Add authentication/authorization, an actual PLC/controller adapter, deployment hardening, and a shared locking strategy before any multi-instance or real-world use.

The implementation is a partial assessment submission and should not be represented as production-ready. The safety gaps above are intentionally listed rather than hidden.

## 6. AI and Tool Usage

GitHub Copilot (AI assistant in VS Code using Copilot SDK) was used to assist with repository analysis, implementation and refinement of the React operator console, and preparation of this assessment documentation. The AI-assisted changes were checked against the source and validated with the project build and backend test suite. No claim is made that AI review replaces engineering, safety, or hardware validation.

## API Reference

The detailed [HTTP API reference](docs/API.md), [Postman collection](docs/postman_collection.json), and [REST Client examples](docs/api.http) are available in `docs`.

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/junctions` | Create a junction |
| `GET` | `/api/junctions` | List junctions and current mode/phase |
| `GET` | `/api/junctions/:id` | Read full state and queue counts |
| `POST` | `/api/junctions/:id/commands` | Request manual green or return to automatic |
| `POST` | `/api/telemetry/events` | Submit vehicle arrival/clear telemetry |
| `POST` | `/api/controller/ack` | Simulate ACK, NACK, OFFLINE, or delayed response |
| `POST` | `/api/controller/behaviour` | Configure simulated controller behavior |
| `GET` | `/api/junctions/:id/history` | Query immutable audit history; supports filters |
| `GET` | `/api/junctions/:id/stream` | Stream junction state over Server-Sent Events |
