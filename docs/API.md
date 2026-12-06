# HTTP API Reference

This reference describes the current simulation API. The API has no authentication and must not be used to control real machinery.

## Base URL and conventions

| Environment | Base URL |
|---|---|
| Local development | `http://localhost:3001` |
| GitHub Pages demo | No HTTP API; browser-local simulation |

The REST endpoints documented below are available when running the Fastify backend locally. The GitHub Pages demo instead executes the deterministic domain engine in the browser and stores state in that browser's local storage; it does not make HTTP requests or provide a shared API. Operations are serialized within one tab; separate tabs do not coordinate timers or writes.

JSON request bodies use `Content-Type: application/json`. Timestamps are Unix epoch milliseconds. The telemetry `timestamp` is retained as event metadata; scheduling wait time uses server receipt time.

Unless noted otherwise, successful JSON endpoints return HTTP `200`. Errors use this shape:

```json
{
  "error": "VALIDATION_ERROR",
  "code": "VALIDATION_ERROR",
  "message": "Malformed telemetry payload",
  "details": {}
}
```

`details` is included for request validation errors. The API currently has no authentication, authorization, or rate limiting.

## Endpoints

### `GET /api/health`

Returns process health.

```json
{ "status": "ok" }
```

### `POST /api/junctions`

Creates a junction and its initial state. `id` is optional; when omitted, the server generates one.

```json
{
  "id": "junction-b",
  "name": "Junction B",
  "timings": {
    "yellowMs": 5000,
    "allRedMs": 2000,
    "minimumGreenMs": 10000,
    "maximumGreenMs": 60000,
    "manualDefaultMs": 60000,
    "manualMaximumMs": 300000,
    "acknowledgementTimeoutMs": 3000
  }
}
```

Required: non-empty `name`. Timing values are integer milliseconds. Current request validation requires `yellowMs >= 3000`, `allRedMs >= 1000`, `minimumGreenMs >= 1000`, and `maximumGreenMs >= 5000`; the other timing fields must be integers.

Returns HTTP `201`:

```json
{ "id": "junction-b", "name": "Junction B", "mode": "AUTOMATIC", "phase": "ALL_RED" }
```

Errors: `400 VALIDATION_ERROR`, `409 JUNCTION_EXISTS`.

Default timings are 5 s yellow, 2 s all-red, 10 s minimum green, 60 s maximum green, 60 s default manual override, 300 s maximum manual override, and 3 s controller acknowledgement timeout.

### `GET /api/junctions`

Lists junction IDs, names, current modes, and phases.

```json
[
  { "id": "junction-a", "name": "Junction A", "mode": "AUTOMATIC", "phase": "ALL_RED" }
]
```

### `GET /api/junctions/:id`

Returns the full current state, derived queue counts, and server time. Queue counts are vehicle counts by direction.

```json
{
  "junctionId": "junction-a",
  "version": 4,
  "mode": "AUTOMATIC",
  "phase": "GREEN_NS",
  "activeAxis": "NS",
  "desiredSignals": { "NORTH": "GREEN", "SOUTH": "GREEN", "EAST": "RED", "WEST": "RED" },
  "actualSignals": { "NORTH": "GREEN", "SOUTH": "GREEN", "EAST": "RED", "WEST": "RED" },
  "phaseStartedAt": 1730000000000,
  "phaseDeadlineAt": 1730000060000,
  "pendingNextAxis": null,
  "pendingCommand": null,
  "manualOverride": null,
  "suspendedManualOverride": null,
  "emergency": null,
  "vehicles": {},
  "tombstones": {},
  "lastSequences": {},
  "controllerStatus": "ONLINE",
  "degradedReason": null,
  "lastTransitionAt": 1730000000000,
  "queues": { "NORTH": 0, "SOUTH": 0, "EAST": 0, "WEST": 0 },
  "serverTime": 1730000000000
}
```

Enums:

- Directions: `NORTH`, `SOUTH`, `EAST`, `WEST`
- Phases: `GREEN_NS`, `GREEN_EW`, `YELLOW_NS`, `YELLOW_EW`, `ALL_RED`, `FAIL_SAFE_RED`
- Modes: `AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`
- Controller status: `ONLINE`, `OFFLINE`, `UNKNOWN`

Error: `404 NOT_FOUND`.

### `POST /api/telemetry/events`

Submits an arrival or clear event. `type` defaults to `VEHICLE_ARRIVED` if omitted.

```json
{
  "event_id": "truck-7-arrival-1",
  "junction_id": "junction-a",
  "vehicle_id": "truck-7",
  "vehicle_type": "TRUCK",
  "direction": "NORTH",
  "sequence_no": 1,
  "timestamp": 1730000000000,
  "type": "VEHICLE_ARRIVED"
}
```

`vehicle_type` is `EMERGENCY`, `TRUCK`, `FORKLIFT`, or `EMPLOYEE_VEHICLE`. `sequence_no` is a non-negative, monotonically increasing integer per vehicle. Use a new globally unique `event_id` for each event. Repeated event IDs are idempotent and return `duplicate: true`; stale sequence numbers are ignored and audited. A clear event can be sent with `type: "VEHICLE_CLEARED"` and a higher sequence number.

New event response:

```json
{
  "duplicate": false,
  "state": {},
  "outcome": { "type": "ACCEPTED", "stateChanged": true }
}
```

Duplicate response:

```json
{ "duplicate": true, "state": {} }
```

Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`.

### `POST /api/junctions/:id/commands`

Requests a manual green intent or returns the junction to automatic scheduling. A command does not directly set lamps or bypass clearance.

Manual request (duration is seconds):

```json
{ "type": "MANUAL_GREEN_REQUEST", "direction": "SOUTH", "duration": 60 }
```

Alternatively, provide `durationMs` as integer milliseconds. If both are present, `durationMs` takes precedence. If omitted, duration defaults to 60 seconds and is capped by the junction's `manualMaximumMs` (300 seconds by default).

Return to automatic:

```json
{ "type": "RETURN_TO_AUTOMATIC" }
```

Accepted response:

```json
{ "state": {}, "outcome": { "type": "ACCEPTED", "stateChanged": true } }
```

Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`, `409` for commands rejected by the current phase/mode, or `503 DEGRADED` when the controller is degraded.

### `POST /api/controller/ack`

Simulates a controller response for a command ID.

```json
{
  "junctionId": "junction-a",
  "commandId": "junction-a-5-GREEN_NS-1730000000000",
  "result": "ACK",
  "delayMs": 0
}
```

`result` is `ACK`, `NACK`, or `OFFLINE`; `delayMs` is an optional non-negative integer. The command ID must match the pending command for the response to affect state. Stale or mismatched responses are ignored and audited. A successful HTTP response means the simulated response was accepted for delivery, not necessarily that it changed controller state.

```json
{ "accepted": true }
```

Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`.

### `POST /api/controller/behaviour`

Configures the simulator for a junction.

```json
{ "junctionId": "junction-a", "behaviour": "DELAYED", "delayMs": 1000 }
```

`behaviour` is `NORMAL`, `MANUAL_MODE`, `OFFLINE`, `NACK_NEXT`, or `DELAYED`. `delayMs` is optional and defaults to 200 ms. Response: `{ "accepted": true }`.

Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`.

### `GET /api/junctions/:id/history`

Returns append-only audit entries in descending timestamp order. Optional query parameters:

| Parameter | Type | Meaning |
|---|---|---|
| `eventType` | string | Exact event type |
| `direction` | enum | `NORTH`, `SOUTH`, `EAST`, or `WEST` |
| `mode` | enum | `AUTOMATIC`, `MANUAL`, `EMERGENCY`, or `DEGRADED` |
| `from` | integer | Inclusive Unix epoch milliseconds |
| `to` | integer | Inclusive Unix epoch milliseconds |
| `limit` | integer | Page size; defaults to 100 and is capped at 1000 |
| `offset` | integer | Number of matching rows to skip; defaults to 0 |

Example: `/api/junctions/junction-a/history?eventType=PHASE_TRANSITION&limit=10&offset=0`

```json
{
  "total": 1,
  "rows": [
    {
      "id": 12,
      "junctionId": "junction-a",
      "timestamp": 1730000000000,
      "eventType": "PHASE_TRANSITION",
      "direction": null,
      "mode": "AUTOMATIC",
      "phase": "GREEN_NS",
      "payload": { "from": "ALL_RED", "to": "GREEN_NS" },
      "version": 4
    }
  ]
}
```

Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`.

### `GET /api/junctions/:id/stream`

Opens a Server-Sent Events stream (`Content-Type: text/event-stream`). The server sends an initial JSON state snapshot and a new snapshot when state changes; heartbeat comments are sent every 15 seconds. Each `data:` value uses the same state shape as `GET /api/junctions/:id`, including `queues` and `serverTime`.

Browser example:

```js
const events = new EventSource('/api/junctions/junction-a/stream')
events.onmessage = (event) => {
  const state = JSON.parse(event.data)
  console.log(state.phase, state.desiredSignals, state.actualSignals)
}
```

Errors before the stream is opened: `404 NOT_FOUND`.

## Error codes and client guidance

| HTTP status | Typical code | Client action |
|---:|---|---|
| 400 | `VALIDATION_ERROR` | Correct the request body or query parameters |
| 404 | `NOT_FOUND` | Check the junction ID |
| 409 | `JUNCTION_EXISTS` or a domain rejection code | Refresh state and resolve the current phase/mode before retrying |
| 503 | `DEGRADED` | Wait for controller recovery; do not retry as a raw signal write |

Domain command rejection is a valid safety outcome, not a transport failure. Preserve the returned code/message for operator feedback.

## Request examples

The REST Client collection and five-request concurrency example are in [`api.http`](./api.http). An importable Postman collection is in [`postman_collection.json`](./postman_collection.json).
