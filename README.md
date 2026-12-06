# Factory Floor Traffic and Bay Interlock System

## Quick Start

```powershell
npm install
npm run dev
npm test
npm run build
```

Backend: http://localhost:3001
Frontend: http://localhost:5173

## Project Structure

- `backend/src/domain` - pure state machine and safety invariants
- `backend/src/persistence` - SQLite and append-only audit repositories
- `backend/src/controller` - simulator and controller adapter
- `backend/src/runtime` - actors, timers, effects and recovery
- `backend/src/api` - Fastify REST and SSE routes
- `frontend/src` - React operator console
- `docs` - API and architecture documentation

## 1. Architecture and Concurrency Strategy

```mermaid
flowchart TD
  API[Fastify transport] --> Runtime[Junction actors and timers]
  Runtime --> Domain[Pure domain engine]
  Runtime --> Persistence[SQLite repositories]
  Runtime --> Controller[Controller adapter]
  Persistence --> Domain
```

Dependencies point inward. The domain folder does not use Node, Fastify, SQLite or clocks. Time is passed as `now`.

All changes for a junction pass through one serial actor promise chain. The actor loads state, calls `step`, commits state plus audit/effect metadata plus telemetry event atomically, and only then executes effects. A version column rejects stale writes. Timers and controller acknowledgements enqueue TICK or ACK work through the same actor.

Example: a Truck, Emergency and Manual request arriving five milliseconds apart are serialized. The actor applies each input in arrival order; emergency preempts, manual can suspend only if valid, and stale concurrent state writes are rejected/retried. No direct signal mutation is possible.

## 2. Scheduling and State Machine

```mermaid
stateDiagram-v2
  [*] --> ALL_RED
  ALL_RED --> GREEN_NS
  ALL_RED --> GREEN_EW
  GREEN_NS --> YELLOW_NS
  GREEN_EW --> YELLOW_EW
  YELLOW_NS --> ALL_RED
  YELLOW_EW --> ALL_RED
  ALL_RED --> FAIL_SAFE_RED: degraded
  FAIL_SAFE_RED --> ALL_RED: recovery ACK
```

| Transition | Timing |
|---|---|
| GREEN to YELLOW | Same axis |
| YELLOW | 5,000 ms |
| ALL_RED | 2,000 ms |
| Minimum green | 10,000 ms |
| Maximum green | 60,000 ms |

Score:

`prioritySum + 2 * queueSize + 0.5 * maximumWaitSeconds + starvationBonus`

Weights: Emergency 100, Truck 5, Forklift 3, Employee Vehicle 1. Starvation bonus is 50 above 60 seconds wait. Equal scores use oldest waiting vehicle, then NS.

Desired and actual signals are separate. ACK changes actual only for the matching current command ID. NACK, OFFLINE and acknowledgement timeout enter DEGRADED/FAIL_SAFE_RED. Recovery starts from ALL_RED with DEGRADED status until controller confirmation.

## 3. Crash Recovery Protocol

Persisted: junction configuration, serialized state, version, processed event IDs, and append-only audit rows. SQLite transactions make these updates atomic.

Not trusted after restart: actual signals and timers. Boot calls RECOVER_FROM_RESTART, sends all-red desired signals, marks DEGRADED with `RESTART_RECOVERY`, and re-arms deadline/safety timers.

- Killed during YELLOW: state reloads YELLOW, but boot forces ALL_RED/DEGRADED until the controller ACK.
- Killed during ALL_RED: same safe recovery sequence.
- Killed during GREEN: actual signals are not trusted; boot sends all red and waits for ACK.
- Killed mid-transaction: SQLite rollback prevents partial state/audit/event commits.

## 4. Assumptions, Questions and Requirement Issues

Telemetry assumes `junction_id`, `direction`, and a `type` field of `VEHICLE_ARRIVED` or `VEHICLE_CLEARED` in addition to the supplied event fields. The queue is derived from the set of present vehicles.

An emergency arriving during YELLOW joins the current clearance and preempts as soon as the existing GREEN/YELLOW/ALL_RED sequence completes. Delayed ACKs after timeout are stale once DEGRADED and are ignored. There is no authentication. The implementation is single-process. `Date.now()` is used only outside the pure domain. AGVs and forklifts share the Forklift-equivalent priority behavior. Only NS/EW conflicts are modelled; turning movements are out of scope.

## 5. Implementation Status and Next Steps

| Item | Status | Notes |
|---|---|---|
| Monorepo scaffold | Completed | npm workspaces |
| Pure domain engine | Completed | Core transitions and invariants |
| Random/property tests | Partial | Seeded tests exist; expansion possible |
| SQLite persistence | Completed | WAL, foreign keys, immutable audit |
| Serial actors/timers | Completed | Per-junction queue and safety tick |
| REST/SSE API | Completed | SSE and JSON routes |
| React console | Partial | Live state, telemetry, commands and audit |
| Postman collection | Completed | Basic collection |
| Authentication | Not started | Internal assessment assumption |
| MQTT adapter | Not started | Next hardware integration |
| Multi-instance locks | Not started | PostgreSQL needed |

## 6. AI and Tool Usage

GitHub Copilot was used for scaffolding, implementation, test generation, documentation and prompt design. All code was reviewed and run by the project owner.

## Environment Variables

```text
PORT=3001
DB_PATH=./data/interlock.db
LOG_LEVEL=info
```

## API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Health |
| POST | `/api/junctions` | Create junction |
| GET | `/api/junctions` | List junctions |
| GET | `/api/junctions/:id` | Full state |
| POST | `/api/junctions/:id/commands` | Manual/return command |
| POST | `/api/telemetry/events` | Vehicle arrived/cleared |
| POST | `/api/controller/ack` | ACK/NACK/OFFLINE |
| POST | `/api/controller/behaviour` | Simulator behaviour |
| GET | `/api/junctions/:id/history` | Audit history |
| GET | `/api/junctions/:id/stream` | SSE state stream |

## Curl Demo

```powershell
curl -X POST http://localhost:3001/api/telemetry/events -H "Content-Type: application/json" -d '{\"event_id\":\"truck-1\",\"junction_id\":\"junction-a\",\"vehicle_id\":\"truck-1\",\"vehicle_type\":\"TRUCK\",\"direction\":\"NORTH\",\"sequence_no\":1,\"timestamp\":0,\"type\":\"VEHICLE_ARRIVED\"}'
curl -X POST http://localhost:3001/api/telemetry/events -H "Content-Type: application/json" -d '{\"event_id\":\"emergency-1\",\"junction_id\":\"junction-a\",\"vehicle_id\":\"emergency-1\",\"vehicle_type\":\"EMERGENCY\",\"direction\":\"EAST\",\"sequence_no\":1,\"timestamp\":0,\"type\":\"VEHICLE_ARRIVED\"}'
```
