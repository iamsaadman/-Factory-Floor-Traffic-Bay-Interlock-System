import { describe, expect, it } from 'vitest'
import { createConfig, DEFAULT_TIMINGS } from '../src/domain/config.js'
import { isTransitionAllowed, assertInvariants, InvariantViolation } from '../src/domain/invariants.js'
import { createInitialState, step } from '../src/domain/engine.js'
import { signalsForPhase } from '../src/domain/transitions.js'
import { applyTelemetry } from '../src/domain/telemetry.js'
import { chooseNextAxis } from '../src/domain/scoring.js'

describe('domain transitions and invariants', () => {
  it('accepts the legal clearance sequence', () => {
    expect(isTransitionAllowed('GREEN_NS', 'YELLOW_NS')).toBe(true)
    expect(isTransitionAllowed('YELLOW_NS', 'ALL_RED')).toBe(true)
    expect(isTransitionAllowed('ALL_RED', 'GREEN_EW')).toBe(true)
  })
  it('rejects direct green to green and conflicting greens', () => {
    expect(isTransitionAllowed('GREEN_NS', 'GREEN_NS')).toBe(false)
    const config = createConfig('junction-a')
    const state = createInitialState(config, 1000)
    state.desiredSignals.EAST = 'GREEN'
    state.desiredSignals.NORTH = 'GREEN'
    expect(() => assertInvariants(state)).toThrow(InvariantViolation)
  })
  it('detects conflicting actual greens', () => {
    const config = createConfig('junction-a')
    const state = createInitialState(config, 1000)
    state.actualSignals.EAST = 'GREEN'
    state.actualSignals.WEST = 'GREEN'
    state.actualSignals.NORTH = 'GREEN'
    expect(() => assertInvariants(state)).toThrow(InvariantViolation)
  })
})

describe('telemetry and scoring', () => {
  it('uses tombstones for clear-before-arrive and ignores stale arrivals', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    const clear = applyTelemetry(state, { eventId: 'c1', type: 'VEHICLE_CLEARED', junctionId: 'junction-a', vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH', sequenceNo: 2, timestamp: 10 }, 10)
    state = clear.state
    const late = applyTelemetry(state, { eventId: 'a1', type: 'VEHICLE_ARRIVED', junctionId: 'junction-a', vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH', sequenceNo: 1, timestamp: 10 }, 10)
    expect(late.outcome.type).toBe('OUT_OF_ORDER_IGNORED')
  })
  it('ignores stale clear events without removing a present vehicle', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state = applyTelemetry(state, { eventId: 'a1', type: 'VEHICLE_ARRIVED', junctionId: 'junction-a', vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH', sequenceNo: 3, timestamp: 10 }, 10).state
    const staleClear = applyTelemetry(state, { eventId: 'c1', type: 'VEHICLE_CLEARED', junctionId: 'junction-a', vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH', sequenceNo: 2, timestamp: 11 }, 11)
    expect(staleClear.outcome).toEqual({ type: 'OUT_OF_ORDER_IGNORED', reason: 'stale_sequence' })
    expect(staleClear.state.vehicles.v1).toBeDefined()
  })
  it('versions accepted telemetry state changes for persistence', () => {
    const config = createConfig('junction-a')
    const state = createInitialState(config, 0)
    const result = step(state, {
      type: 'VEHICLE_ARRIVED',
      eventId: 'arrival-1',
      junctionId: 'junction-a',
      vehicleId: 'v1',
      vehicleType: 'TRUCK',
      direction: 'NORTH',
      sequenceNo: 1,
      timestamp: 10,
    }, 10, config)
    expect(result.state.version).toBe(state.version + 1)
    expect(result.outcome).toEqual({ type: 'ACCEPTED', stateChanged: true })
  })
  it('starvation and emergency affect scores deterministically', () => {
    const config = createConfig('junction-a')
    const state = createInitialState(config, 0)
    state.vehicles.v1 = { vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH', arrivedAt: 0, sequenceNo: 1 }
    state.vehicles.v2 = { vehicleId: 'v2', vehicleType: 'EMERGENCY', direction: 'EAST', arrivedAt: 0, sequenceNo: 1 }
    const choice = chooseNextAxis(state, 61000, config)
    expect(choice.axis).toBe('EW')
    expect(choice.scores.EW).toBeGreaterThan(choice.scores.NS)
  })
})

describe('engine timing and degradation', () => {
  it('performs yellow then all-red then green with exact delays', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state = step(state, { type: 'TICK' }, 0, config).state
    state = { ...state, phase: 'GREEN_NS', desiredSignals: signalsForPhase('GREEN_NS'), phaseStartedAt: 0, phaseDeadlineAt: 10000, actualSignals: signalsForPhase('GREEN_NS'), activeAxis: 'NS', pendingCommand: null }
    const yellow = step(state, { type: 'TICK' }, 10000, config)
    expect(yellow.state.phase).toBe('YELLOW_NS')
    expect(yellow.state.phaseDeadlineAt).toBe(15000)
    const allRed = step({ ...yellow.state, pendingCommand: null }, { type: 'TICK' }, 15000, config)
    expect(allRed.state.phase).toBe('ALL_RED')
    expect(allRed.state.phaseDeadlineAt).toBe(17000)
  })
  it('extends green when the scheduler selects the already-active axis', () => {
    const config = createConfig('junction-a', { minimumGreenMs: 1000, maximumGreenMs: 10000 })
    const state = {
      ...createInitialState(config, 0),
      phase: 'GREEN_NS' as const,
      desiredSignals: signalsForPhase('GREEN_NS'),
      actualSignals: signalsForPhase('GREEN_NS'),
      phaseStartedAt: 0,
      phaseDeadlineAt: 10000,
    }
    const result = step(state, { type: 'TICK' }, 10000, config)
    expect(result.state.phase).toBe('GREEN_NS')
    expect(result.state.phaseDeadlineAt).toBe(20000)
    expect(result.effects.some((effect) => effect.type === 'WRITE_AUDIT' && effect.eventType === 'GREEN_EXTENDED')).toBe(true)
  })
  it('nack puts the junction fail-safe degraded', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state.pendingCommand = { commandId: 'c1', sentAt: 0, deadline: 3000, targetSignals: signalsForPhase('ALL_RED') }
    const result = step(state, { type: 'CONTROLLER_ACK', commandId: 'c1', result: 'NACK' }, 100, config)
    expect(result.state.mode).toBe('DEGRADED')
    expect(result.state.phase).toBe('FAIL_SAFE_RED')
  })
  it('ignores stale negative controller responses instead of degrading the active command', () => {
    const config = createConfig('junction-a')
    const state = {
      ...createInitialState(config, 0),
      pendingCommand: { commandId: 'current', sentAt: 0, deadline: 3000, targetSignals: signalsForPhase('ALL_RED') },
    }
    const result = step(state, { type: 'CONTROLLER_ACK', commandId: 'stale', result: 'NACK' }, 100, config)
    expect(result.state.mode).toBe('AUTOMATIC')
    expect(result.state.pendingCommand?.commandId).toBe('current')
    expect(result.outcome).toEqual({ type: 'IGNORED', reason: 'stale command id' })
  })
  it('waits for the all-red deadline before granting an emergency green', () => {
    const config = createConfig('junction-a')
    const initial = { ...createInitialState(config, 0), phaseDeadlineAt: 5000 }
    const arrived = step(initial, {
      type: 'VEHICLE_ARRIVED',
      eventId: 'emergency-1',
      junctionId: 'junction-a',
      vehicleId: 'emergency-1',
      vehicleType: 'EMERGENCY',
      direction: 'EAST',
      sequenceNo: 1,
      timestamp: 1000,
    }, 1000, config)
    expect(arrived.state.phase).toBe('ALL_RED')
    expect(arrived.state.mode).toBe('EMERGENCY')
    const early = step(arrived.state, { type: 'TICK' }, 4999, config)
    expect(early.state.phase).toBe('ALL_RED')
    const afterClearance = step(early.state, { type: 'TICK' }, 5000, config)
    expect(afterClearance.state.phase).toBe('GREEN_EW')
    expect(afterClearance.state.desiredSignals.EAST).toBe('GREEN')
  })
  it('serves the first emergency axis before switching to another waiting emergency', () => {
    const config = createConfig('junction-a', { acknowledgementTimeoutMs: 30000 })
    const initial = {
      ...createInitialState(config, 0),
      mode: 'EMERGENCY' as const,
      phase: 'GREEN_NS' as const,
      desiredSignals: signalsForPhase('GREEN_NS'),
      actualSignals: signalsForPhase('GREEN_NS'),
      phaseStartedAt: 0,
      phaseDeadlineAt: 60000,
      emergency: { direction: 'NORTH' as const, vehicleIds: ['north-1', 'east-1'], suspendedManual: null, startedAt: 0 },
      vehicles: {
        'north-1': { vehicleId: 'north-1', vehicleType: 'EMERGENCY' as const, direction: 'NORTH' as const, arrivedAt: 0, sequenceNo: 1 },
        'east-1': { vehicleId: 'east-1', vehicleType: 'EMERGENCY' as const, direction: 'EAST' as const, arrivedAt: 1, sequenceNo: 1 },
      },
      lastSequences: { 'north-1': 1, 'east-1': 1 },
    }
    const clearFirst = step(initial, {
      type: 'VEHICLE_CLEARED',
      eventId: 'north-cleared',
      junctionId: 'junction-a',
      vehicleId: 'north-1',
      vehicleType: 'EMERGENCY',
      direction: 'NORTH',
      sequenceNo: 2,
      timestamp: 5000,
    }, 5000, config)
    expect(clearFirst.state.emergency?.direction).toBe('EAST')
    expect(clearFirst.state.phase).toBe('GREEN_NS')
    const yellow = step(clearFirst.state, { type: 'TICK' }, 10000, config)
    expect(yellow.state.phase).toBe('YELLOW_NS')
    const allRed = step(yellow.state, { type: 'TICK' }, 15000, config)
    expect(allRed.state.phase).toBe('ALL_RED')
    const nextEmergency = step(allRed.state, { type: 'TICK' }, 17000, config)
    expect(nextEmergency.state.phase).toBe('GREEN_EW')
    expect(nextEmergency.state.mode).toBe('EMERGENCY')
  })
  it('returns an expired manual green to automatic through yellow clearance', () => {
    const config = createConfig('junction-a')
    const manualState = {
      ...createInitialState(config, 0),
      mode: 'MANUAL' as const,
      phase: 'GREEN_NS' as const,
      desiredSignals: signalsForPhase('GREEN_NS'),
      actualSignals: signalsForPhase('GREEN_NS'),
      phaseStartedAt: 0,
      phaseDeadlineAt: 60000,
      manualOverride: { axis: 'NS' as const, direction: 'NORTH' as const, expiresAt: 1000, remainingMs: 1000, originalDurationMs: 1000 },
    }
    const result = step(manualState, { type: 'TICK' }, 1000, config)
    expect(result.state.mode).toBe('AUTOMATIC')
    expect(result.state.phase).toBe('YELLOW_NS')
    expect(result.state.desiredSignals.NORTH).toBe('YELLOW')
  })
  it('deterministically rejects a manual request during transition', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state = { ...state, phase: 'YELLOW_NS', desiredSignals: signalsForPhase('YELLOW_NS') }
    const result = step(state, { type: 'MANUAL_GREEN_REQUEST', direction: 'EAST', durationMs: 60000 }, 1000, config)
    expect(result.outcome.type).toBe('REJECTED')
  })
})
