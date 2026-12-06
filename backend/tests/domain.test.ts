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
  it('nack puts the junction fail-safe degraded', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state.pendingCommand = { commandId: 'c1', sentAt: 0, deadline: 3000, targetSignals: signalsForPhase('ALL_RED') }
    const result = step(state, { type: 'CONTROLLER_ACK', commandId: 'c1', result: 'NACK' }, 100, config)
    expect(result.state.mode).toBe('DEGRADED')
    expect(result.state.phase).toBe('FAIL_SAFE_RED')
  })
  it('deterministically rejects a manual request during transition', () => {
    const config = createConfig('junction-a')
    let state = createInitialState(config, 0)
    state = { ...state, phase: 'YELLOW_NS', desiredSignals: signalsForPhase('YELLOW_NS') }
    const result = step(state, { type: 'MANUAL_GREEN_REQUEST', direction: 'EAST', durationMs: 60000 }, 1000, config)
    expect(result.outcome.type).toBe('REJECTED')
  })
})
