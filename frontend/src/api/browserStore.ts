import { createConfig } from '../../../backend/src/domain/config.js'
import { createInitialState, step } from '../../../backend/src/domain/engine.js'
import type { DomainInput, Effect, JunctionConfig, JunctionState as DomainState, TelemetryEvent, VehicleType } from '../../../backend/src/domain/types.js'
import { ApiError } from './errors'
import type { HistoryFilters, Mode } from './client'
import type { Direction, JunctionState } from './types'

const storageKey = 'factory-interlock-browser-simulation-v1'
const directions: Direction[] = ['NORTH', 'SOUTH', 'EAST', 'WEST']
const vehicleTypes: VehicleType[] = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE']
const maxAuditRows = 5000
const maxRememberedEvents = 10000

type ControllerBehaviour = 'NORMAL' | 'MANUAL_MODE' | 'OFFLINE' | 'NACK_NEXT' | 'DELAYED'
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

interface BrowserAuditRow {
  id: number
  timestamp: number
  eventType: string
  mode: Mode
  phase: string
  direction: Direction | null
}

interface BrowserJunction {
  id: string
  name: string
  config: JunctionConfig
  state: DomainState
  audit: BrowserAuditRow[]
}

interface BrowserData {
  schemaVersion: 1
  nextAuditId: number
  junctions: Record<string, BrowserJunction>
  eventIds: string[]
  behaviours: Record<string, { behaviour: ControllerBehaviour; delayMs: number }>
}

function initialData(now: number): BrowserData {
  const config = createConfig('junction-a')
  const state = createInitialState(config, now)
  return {
    schemaVersion: 1,
    nextAuditId: 2,
    junctions: {
      'junction-a': {
        id: 'junction-a',
        name: 'Junction A',
        config,
        state,
        audit: [{ id: 1, timestamp: now, eventType: 'JUNCTION_CREATED', mode: state.mode, phase: state.phase, direction: null }],
      },
    },
    eventIds: [],
    behaviours: { 'junction-a': { behaviour: 'NORMAL', delayMs: 200 } },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDirection(value: unknown): value is Direction {
  return typeof value === 'string' && directions.some((direction) => direction === value)
}

function isVehicleType(value: unknown): value is VehicleType {
  return typeof value === 'string' && vehicleTypes.some((vehicleType) => vehicleType === value)
}

function isBrowserJunction(value: unknown): value is BrowserJunction {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && isRecord(value.config)
    && isRecord(value.state)
    && typeof value.state.junctionId === 'string'
    && isRecord(value.state.vehicles)
    && Array.isArray(value.audit)
}

function isBrowserData(value: unknown): value is BrowserData {
  return isRecord(value)
    && value.schemaVersion === 1
    && Number.isInteger(value.nextAuditId)
    && isRecord(value.junctions)
    && Object.values(value.junctions).every(isBrowserJunction)
    && Array.isArray(value.eventIds)
    && value.eventIds.every((eventId) => typeof eventId === 'string')
    && isRecord(value.behaviours)
}

export function createBrowserApi(storage: StoragePort, clock: () => number = Date.now) {
  let queue: Promise<unknown> = Promise.resolve()
  let initialized = false
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function serialize<T>(work: () => T | Promise<T>): Promise<T> {
    const result = queue.then(work, work)
    queue = result.then(() => undefined, () => undefined)
    return result
  }

  function persist(data: BrowserData): void {
    try {
      storage.setItem(storageKey, JSON.stringify(data))
    } catch {
      throw new ApiError(500, 'BROWSER_STORAGE_UNAVAILABLE', 'Could not save simulation data in this browser')
    }
  }

  function load(): BrowserData {
    let raw: string | null
    try {
      raw = storage.getItem(storageKey)
    } catch {
      throw new ApiError(500, 'BROWSER_STORAGE_UNAVAILABLE', 'Could not read simulation data from this browser')
    }
    if (raw === null) {
      const created = initialData(clock())
      persist(created)
      return created
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new ApiError(500, 'BROWSER_DATA_CORRUPT', 'Saved simulation data is invalid. Reset the browser simulation to continue.')
    }
    if (!isBrowserData(parsed)) {
      throw new ApiError(500, 'BROWSER_DATA_CORRUPT', 'Saved simulation data has an unsupported format. Reset the browser simulation to continue.')
    }
    return parsed
  }

  function scheduleTick(junctionId: string, deadline: number): void {
    const existing = timers.get(junctionId)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      timers.delete(junctionId)
      void enqueue(junctionId, { type: 'TICK' }).catch(reportAsyncError)
    }, Math.max(0, deadline - clock()))
    timers.set(junctionId, timer)
  }

  function initializeRuntime(data: BrowserData): void {
    if (initialized) return
    initialized = true
    for (const record of Object.values(data.junctions)) {
      const deadline = record.state.pendingCommand?.deadline ?? record.state.phaseDeadlineAt
      scheduleTick(record.id, deadline)
    }
  }

  function ensureData(): BrowserData {
    const data = load()
    initializeRuntime(data)
    return data
  }

  function reportAsyncError(error: unknown): void {
    const message = error instanceof Error ? error.message : 'Browser simulation could not finish an automatic update'
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('factory-interlock-simulation-error', { detail: message }))
    }
  }

  function recordAudit(
    data: BrowserData,
    junction: BrowserJunction,
    timestamp: number,
    eventType: string,
    mode: Mode,
    phase: string,
    direction: Direction | null,
  ): void {
    junction.audit.push({ id: data.nextAuditId++, timestamp, eventType, mode, phase, direction })
    if (junction.audit.length > maxAuditRows) junction.audit.splice(0, junction.audit.length - maxAuditRows)
  }

  function visibleState(state: DomainState): JunctionState {
    const queues = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 }
    for (const vehicle of Object.values(state.vehicles)) queues[vehicle.direction] += 1
    return {
      junctionId: state.junctionId,
      version: state.version,
      mode: state.mode,
      phase: state.phase,
      desiredSignals: state.desiredSignals,
      actualSignals: state.actualSignals,
      phaseDeadlineAt: state.phaseDeadlineAt,
      pendingCommand: state.pendingCommand ? { commandId: state.pendingCommand.commandId } : null,
      controllerStatus: state.controllerStatus,
      queues,
      serverTime: clock(),
    }
  }

  function recordEffects(data: BrowserData, junction: BrowserJunction, effects: Effect[], timestamp: number): void {
    for (const effect of effects) {
      if (effect.type === 'WRITE_AUDIT') {
        recordAudit(data, junction, timestamp, effect.eventType, effect.mode, effect.phase, effect.direction)
      }
    }
  }

  function executeEffects(junctionId: string, effects: Effect[]): void {
    for (const effect of effects) {
      if (effect.type === 'SCHEDULE_TICK') scheduleTick(junctionId, effect.deadline)
      if (effect.type === 'SEND_TO_CONTROLLER') void scheduleControllerResponse(junctionId, effect.commandId).catch(reportAsyncError)
    }
  }

  async function scheduleControllerResponse(junctionId: string, commandId: string): Promise<void> {
    const response = await serialize(() => {
      const data = ensureData()
      const setting = data.behaviours[junctionId] ?? { behaviour: 'NORMAL' as const, delayMs: 200 }
      if (setting.behaviour === 'OFFLINE' || setting.behaviour === 'MANUAL_MODE') return null
      if (setting.behaviour === 'NACK_NEXT') {
        data.behaviours[junctionId] = { behaviour: 'NORMAL', delayMs: 200 }
        persist(data)
        return { result: 'NACK' as const, delayMs: 50 }
      }
      return {
        result: 'ACK' as const,
        delayMs: setting.behaviour === 'DELAYED' ? setting.delayMs : 200,
      }
    })
    if (!response) return
    setTimeout(() => {
      void enqueue(junctionId, { type: 'CONTROLLER_ACK', commandId, result: response.result }).catch(reportAsyncError)
    }, response.delayMs)
  }

  async function enqueue(junctionId: string, input: DomainInput) {
    const applied = await serialize(() => {
      const data = ensureData()
      const junction = data.junctions[junctionId]
      if (!junction) throw new ApiError(404, 'NOT_FOUND', 'Junction not found')
      const timestamp = clock()
      const result = step(junction.state, input, timestamp, junction.config)
      junction.state = result.state
      recordEffects(data, junction, result.effects, timestamp)
      persist(data)
      return result
    })
    executeEffects(junctionId, applied.effects)
    return applied
  }

  function checkJunction(data: BrowserData, id: string): BrowserJunction {
    const junction = data.junctions[id]
    if (!junction) throw new ApiError(404, 'NOT_FOUND', 'Junction not found')
    return junction
  }

  function commandInput(payload: unknown): DomainInput {
    if (!isRecord(payload) || typeof payload.type !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Malformed command')
    }
    if (payload.type === 'RETURN_TO_AUTOMATIC') return { type: 'RETURN_TO_AUTOMATIC' }
    if (payload.type !== 'MANUAL_GREEN_REQUEST' || !isDirection(payload.direction)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Malformed command')
    }
    const durationMs = payload.durationMs
    const durationSeconds = payload.duration
    if (durationMs !== undefined && (!Number.isInteger(durationMs) || Number(durationMs) < 0)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Manual duration must be a non-negative integer')
    }
    if (durationSeconds !== undefined && (!Number.isInteger(durationSeconds) || Number(durationSeconds) < 0)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Manual duration must be a non-negative integer')
    }
    const milliseconds = durationMs !== undefined
      ? Number(durationMs)
      : durationSeconds !== undefined
        ? Number(durationSeconds) * 1000
        : 60000
    return { type: 'MANUAL_GREEN_REQUEST', direction: payload.direction, durationMs: milliseconds }
  }

  async function history(id: string, filters: HistoryFilters = {}) {
    return serialize(() => {
      const data = ensureData()
      const junction = checkJunction(data, id)
      let rows = [...junction.audit]
      if (filters.eventType) rows = rows.filter((row) => row.eventType === filters.eventType)
      if (filters.direction) rows = rows.filter((row) => row.direction === filters.direction)
      if (filters.mode) rows = rows.filter((row) => row.mode === filters.mode)
      if (filters.from !== undefined) rows = rows.filter((row) => row.timestamp >= filters.from!)
      if (filters.to !== undefined) rows = rows.filter((row) => row.timestamp <= filters.to!)
      rows.sort((a, b) => b.id - a.id)
      const total = rows.length
      const offset = Math.max(0, Math.floor(filters.offset ?? 0))
      const limit = Math.min(100, Math.max(1, Math.floor(filters.limit ?? 50)))
      return { total, rows: rows.slice(offset, offset + limit) }
    })
  }

  return {
    junctions: async () => serialize(() => {
      const data = ensureData()
      return Object.values(data.junctions).map((junction) => ({
        id: junction.id,
        name: junction.name,
        mode: junction.state.mode,
        phase: junction.state.phase,
      }))
    }),

    state: async (id: string) => serialize(() => {
      const data = ensureData()
      return visibleState(checkJunction(data, id).state)
    }),

    telemetry: async (
      id: string,
      payload: {
        event_id: string
        vehicle_id: string
        vehicle_type: string
        direction: Direction
        sequence_no: number
        timestamp: number
        type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED'
      },
    ) => {
      const result = await serialize(() => {
        const data = ensureData()
        const junction = checkJunction(data, id)
        if (typeof payload.event_id !== 'string' || payload.event_id.length === 0
          || typeof payload.vehicle_id !== 'string' || payload.vehicle_id.length === 0
          || !isVehicleType(payload.vehicle_type) || !isDirection(payload.direction)
          || !Number.isInteger(payload.sequence_no) || payload.sequence_no < 0
          || !Number.isInteger(payload.timestamp) || payload.timestamp < 0) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'Malformed telemetry payload')
        }
        if (data.eventIds.includes(payload.event_id)) {
          return { duplicate: true as const, state: visibleState(junction.state) }
        }
        data.eventIds.push(payload.event_id)
        if (data.eventIds.length > maxRememberedEvents) data.eventIds.splice(0, data.eventIds.length - maxRememberedEvents)
        const event: TelemetryEvent = {
          eventId: payload.event_id,
          junctionId: id,
          vehicleId: payload.vehicle_id,
          vehicleType: payload.vehicle_type,
          direction: payload.direction,
          sequenceNo: payload.sequence_no,
          timestamp: payload.timestamp,
          type: payload.type,
        }
        const input: DomainInput = { ...event }
        const timestamp = clock()
        const applied = step(junction.state, input, timestamp, junction.config)
        junction.state = applied.state
        recordEffects(data, junction, applied.effects, timestamp)
        recordAudit(data, junction, timestamp, payload.type, applied.state.mode, applied.state.phase, payload.direction)
        persist(data)
        return { duplicate: false as const, state: visibleState(applied.state), outcome: applied.outcome, effects: applied.effects }
      })
      if (!result.duplicate) executeEffects(id, result.effects)
      if (result.duplicate) return result
      return { duplicate: false, state: result.state, outcome: result.outcome }
    },

    command: async (id: string, payload: unknown) => {
      const result = await enqueue(id, commandInput(payload))
      if (result.outcome.type === 'REJECTED') {
        const status = result.outcome.code === 'DEGRADED' ? 503 : 409
        throw new ApiError(status, result.outcome.code, result.outcome.reason)
      }
      return { state: visibleState(result.state) }
    },

    ack: async (id: string, commandId: string, result: 'ACK' | 'NACK' | 'OFFLINE', delayMs?: number) => {
      await serialize(() => { checkJunction(ensureData(), id) })
      const applyAck = () => enqueue(id, { type: 'CONTROLLER_ACK', commandId, result })
      if (delayMs !== undefined && delayMs > 0) {
        setTimeout(() => { void applyAck().catch(reportAsyncError) }, delayMs)
      } else {
        await applyAck()
      }
      return { accepted: true }
    },

    behavior: async (id: string, behaviour: ControllerBehaviour, delayMs = 200) => serialize(() => {
      const data = ensureData()
      checkJunction(data, id)
      data.behaviours[id] = { behaviour, delayMs }
      persist(data)
      return { accepted: true }
    }),

    history,

    create: async (payload: { id?: string; name: string }) => {
      const created = await serialize(() => {
        const data = ensureData()
        if (typeof payload.name !== 'string' || !payload.name.trim()) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'Junction name is required')
        }
        const id = payload.id ?? `junction-${globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10)}`
        if (data.junctions[id]) throw new ApiError(409, 'JUNCTION_EXISTS', 'Junction already exists')
        const config = createConfig(id)
        const state = createInitialState(config, clock())
        data.junctions[id] = { id, name: payload.name.trim(), config, state, audit: [] }
        data.behaviours[id] = { behaviour: 'NORMAL', delayMs: 200 }
        recordAudit(data, data.junctions[id], clock(), 'JUNCTION_CREATED', state.mode, state.phase, null)
        persist(data)
        return { id, record: data.junctions[id] }
      })
      scheduleTick(created.id, created.record.state.phaseDeadlineAt)
      return { id: created.id }
    },

    reset: async () => serialize(() => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      initialized = false
      try {
        storage.removeItem(storageKey)
      } catch {
        throw new ApiError(500, 'BROWSER_STORAGE_UNAVAILABLE', 'Could not reset simulation data in this browser')
      }
      const data = ensureData()
      return data
    }),

    dispose: () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      initialized = false
    },
  }
}
