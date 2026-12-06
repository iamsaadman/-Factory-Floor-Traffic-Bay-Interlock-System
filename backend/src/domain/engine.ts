import type { AxisGroup, Direction, DomainInput, Effect, JunctionConfig, JunctionState, Signals, StepResult, TelemetryEvent } from './types.js'
import { axisOf, oppositeAxis, signalsForPhase } from './transitions.js'
import { assertInvariants, isTransitionAllowed } from './invariants.js'
import { chooseNextAxis } from './scoring.js'
import { applyTelemetry } from './telemetry.js'
import { restoreManualAfterEmergency, suspendManual } from './arbitration.js'

const allRed = (): Signals => signalsForPhase('ALL_RED')

function commandId(state: JunctionState): string {
  return `${state.junctionId}-${state.version + 1}-${state.phase}-${state.lastTransitionAt}`
}

function withCommand(state: JunctionState, now: number, config: JunctionConfig, desired: Signals, phase: JunctionState['phase'], phaseDeadline: number, nextAxis: AxisGroup | null = null): { state: JunctionState; effects: Effect[] } {
  const id = commandId(state)
  const version = state.version + 1
  const newState: JunctionState = {
    ...state,
    version,
    phase,
    activeAxis: state.activeAxis,
    desiredSignals: desired,
    phaseStartedAt: now,
    phaseDeadlineAt: phaseDeadline,
    pendingNextAxis: nextAxis,
    pendingCommand: { commandId: id, sentAt: now, deadline: now + config.acknowledgementTimeoutMs, targetSignals: desired },
    lastTransitionAt: now,
  }
  const effects: Effect[] = [
    { type: 'SEND_TO_CONTROLLER', junctionId: state.junctionId, commandId: id, signals: desired },
    { type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'PHASE_TRANSITION', direction: null, mode: newState.mode, phase, payload: { from: state.phase, to: phase, desired }, version },
    { type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: phaseDeadline },
  ]
  return { state: newState, effects }
}

export function createInitialState(config: JunctionConfig, now: number): JunctionState {
  return {
    junctionId: config.junctionId,
    version: 0,
    mode: 'AUTOMATIC',
    phase: 'ALL_RED',
    activeAxis: 'NS',
    desiredSignals: allRed(),
    actualSignals: allRed(),
    phaseStartedAt: now,
    phaseDeadlineAt: now + 0,
    pendingNextAxis: null,
    pendingCommand: null,
    manualOverride: null,
    suspendedManualOverride: null,
    emergency: null,
    vehicles: {},
    tombstones: {},
    lastSequences: {},
    controllerStatus: 'UNKNOWN',
    degradedReason: null,
    lastTransitionAt: now,
  }
}

function degrade(state: JunctionState, now: number, reason: string): StepResult {
  const desired = allRed()
  const id = state.pendingCommand?.commandId ?? `${state.junctionId}-${state.version + 1}-fail-safe`
  const next: JunctionState = {
    ...state,
    version: state.version + 1,
    mode: 'DEGRADED',
    phase: 'FAIL_SAFE_RED',
    desiredSignals: desired,
    pendingCommand: null,
    degradedReason: reason,
    lastTransitionAt: now,
  }
  return {
    state: next,
    outcome: { type: 'ACCEPTED', stateChanged: true },
    effects: [
      { type: 'SEND_TO_CONTROLLER', junctionId: state.junctionId, commandId: id, signals: desired },
      { type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'DEGRADED', direction: null, mode: 'DEGRADED', phase: 'FAIL_SAFE_RED', payload: { reason }, version: next.version },
      { type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: now + 1000 },
    ],
  }
}

function telemetryInput(input: DomainInput): TelemetryEvent | null {
  if (input.type !== 'VEHICLE_ARRIVED' && input.type !== 'VEHICLE_CLEARED') return null
  return input as unknown as TelemetryEvent
}

function stepInternal(state: JunctionState, input: DomainInput, now: number, config: JunctionConfig): StepResult {
  if (input.type === 'CONTROLLER_ACK') {
    if (!state.pendingCommand || state.pendingCommand.commandId !== input.commandId) {
      return {
        state,
        effects: [{
          type: 'WRITE_AUDIT',
          junctionId: state.junctionId,
          eventType: 'STALE_CONTROLLER_RESPONSE',
          direction: null,
          mode: state.mode,
          phase: state.phase,
          payload: { commandId: input.commandId, result: input.result },
          version: state.version,
        }],
        outcome: { type: 'IGNORED', reason: 'stale command id' },
      }
    }
    if (input.result !== 'ACK') return degrade(state, now, input.result === 'NACK' ? 'CONTROLLER_NACK' : 'CONTROLLER_OFFLINE')
    const next: JunctionState = { ...state, actualSignals: { ...state.desiredSignals }, pendingCommand: null, controllerStatus: 'ONLINE', version: state.version + 1, lastTransitionAt: now }
    if (state.degradedReason === 'RESTART_RECOVERY') {
      const changed = withCommand({ ...next, mode: 'AUTOMATIC', degradedReason: null, phase: 'ALL_RED' }, now, config, allRed(), 'ALL_RED', now + config.allRedMs)
      const result = { ...changed, outcome: { type: 'ACCEPTED', stateChanged: true } as const }
      assertInvariants(result.state)
      return result
    }
    assertInvariants(next)
    return { state: next, effects: [{ type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'CONTROLLER_ACK', direction: null, mode: next.mode, phase: next.phase, payload: { commandId: input.commandId }, version: next.version }], outcome: { type: 'ACCEPTED', stateChanged: true } }
  }

  if (input.type === 'RECOVER_FROM_RESTART') {
    const next: JunctionState = { ...state, mode: 'DEGRADED', phase: 'FAIL_SAFE_RED', desiredSignals: allRed(), actualSignals: { ...state.actualSignals }, pendingCommand: null, degradedReason: 'RESTART_RECOVERY', version: state.version + 1, lastTransitionAt: now }
    const id = `${next.junctionId}-${next.version}-recovery`
    next.pendingCommand = { commandId: id, sentAt: now, deadline: now + config.acknowledgementTimeoutMs, targetSignals: allRed() }
    const result: StepResult = { state: next, effects: [{ type: 'SEND_TO_CONTROLLER', junctionId: state.junctionId, commandId: id, signals: allRed() }, { type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'RECOVERY', direction: null, mode: 'DEGRADED', phase: 'FAIL_SAFE_RED', payload: { reason: 'RESTART_RECOVERY' }, version: next.version }, { type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: now + config.acknowledgementTimeoutMs }], outcome: { type: 'ACCEPTED', stateChanged: true } }
    assertInvariants(result.state)
    return result
  }

  if (input.type === 'TICK') {
    if (state.pendingCommand && now >= state.pendingCommand.deadline) return degrade(state, now, 'ACKNOWLEDGEMENT_TIMEOUT')
    if (state.mode !== 'DEGRADED' && state.manualOverride && now >= state.manualOverride.expiresAt) {
      const next: JunctionState = {
        ...state,
        mode: 'AUTOMATIC',
        manualOverride: null,
        pendingNextAxis: null,
        version: state.version + 1,
        lastTransitionAt: now,
      }
      if (state.phase === 'GREEN_NS' || state.phase === 'GREEN_EW') {
        const yellow = state.phase === 'GREEN_NS' ? 'YELLOW_NS' : 'YELLOW_EW'
        const result = withCommand(next, now, config, signalsForPhase(yellow), yellow, now + config.yellowMs)
        assertInvariants(result.state)
        return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
      assertInvariants(next)
      return { state: next, effects: [], outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
    if (state.mode === 'EMERGENCY') {
      const emergencyVehicles = Object.values(state.vehicles).filter((vehicle) => vehicle.vehicleType === 'EMERGENCY')
      const currentGreenAxis = state.phase === 'GREEN_NS' ? 'NS' : state.phase === 'GREEN_EW' ? 'EW' : null
      const otherAxisEmergencyWaiting = currentGreenAxis !== null && emergencyVehicles.some((vehicle) => axisOf(vehicle.direction) !== currentGreenAxis)
      const elapsedGreen = now - state.phaseStartedAt
      if (otherAxisEmergencyWaiting && elapsedGreen < config.minimumGreenMs) {
        return {
          state,
          effects: [{ type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: state.phaseStartedAt + config.minimumGreenMs }],
          outcome: { type: 'IGNORED', reason: 'minimum emergency green not reached' },
        }
      }
      if (otherAxisEmergencyWaiting && currentGreenAxis && elapsedGreen >= config.minimumGreenMs) {
        const yellow = currentGreenAxis === 'NS' ? 'YELLOW_NS' : 'YELLOW_EW'
        const result = withCommand(state, now, config, signalsForPhase(yellow), yellow, now + config.yellowMs)
        assertInvariants(result.state)
        return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
      if (emergencyVehicles.length === 0) {
        const elapsed = now - state.phaseStartedAt
        if (elapsed >= config.minimumGreenMs) {
          const restored = restoreManualAfterEmergency(state, now)
          const next = withCommand(restored, now, config, allRed(), 'ALL_RED', now + config.allRedMs)
          assertInvariants(next.state)
          return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
        }
      }
    }
    if (state.mode === 'DEGRADED') {
      return { state, effects: [{ type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: now + 1000 }], outcome: { type: 'IGNORED', reason: 'degraded' } }
    }
    if (now < state.phaseDeadlineAt) return { state, effects: [], outcome: { type: 'IGNORED', reason: 'deadline not reached' } }
    if (state.mode === 'AUTOMATIC'
      && (state.phase === 'GREEN_NS' || state.phase === 'GREEN_EW')
      && now - state.phaseStartedAt >= config.maximumGreenMs) {
      const decision = chooseNextAxis(state, now, config)
      if (decision.axis === state.activeAxis) {
        const next: JunctionState = {
          ...state,
          phaseStartedAt: now,
          phaseDeadlineAt: now + config.maximumGreenMs,
          version: state.version + 1,
          lastTransitionAt: now,
        }
        const result: StepResult = {
          state: next,
          effects: [
            { type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'GREEN_EXTENDED', direction: null, mode: next.mode, phase: next.phase, payload: { axis: decision.axis, reason: decision.reason, scores: decision.scores }, version: next.version },
            { type: 'SCHEDULE_TICK', junctionId: state.junctionId, deadline: next.phaseDeadlineAt },
          ],
          outcome: { type: 'ACCEPTED', stateChanged: true },
        }
        assertInvariants(result.state)
        return result
      }
    }
    if (state.phase === 'GREEN_NS') {
      const next = withCommand(state, now, config, signalsForPhase('YELLOW_NS'), 'YELLOW_NS', now + config.yellowMs)
      assertInvariants(next.state)
      return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
    if (state.phase === 'GREEN_EW') {
      const next = withCommand(state, now, config, signalsForPhase('YELLOW_EW'), 'YELLOW_EW', now + config.yellowMs)
      assertInvariants(next.state)
      return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
    if (state.phase === 'YELLOW_NS' || state.phase === 'YELLOW_EW') {
      const next = withCommand(state, now, config, allRed(), 'ALL_RED', now + config.allRedMs)
      assertInvariants(next.state)
      return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
    if (state.phase === 'ALL_RED') {
      let axis: AxisGroup
      if (state.mode === 'EMERGENCY' && state.emergency) axis = axisOf(state.emergency.direction)
      else if (state.mode === 'MANUAL' && state.manualOverride) axis = state.manualOverride.axis
      else if (state.pendingNextAxis) axis = state.pendingNextAxis
      else axis = chooseNextAxis(state, now, config).axis
      const phase = axis === 'NS' ? 'GREEN_NS' : 'GREEN_EW'
      const green = signalsForPhase(phase)
      const deadline = now + (axis === state.activeAxis ? config.maximumGreenMs : Math.max(config.minimumGreenMs, config.maximumGreenMs))
      const next = withCommand({ ...state, activeAxis: axis, phase: 'ALL_RED' }, now, config, green, phase, deadline)
      assertInvariants(next.state)
      return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
  }

  if (input.type === 'MANUAL_GREEN_REQUEST') {
    if (state.mode === 'DEGRADED') return { state, effects: [{ type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'COMMAND_REJECTED', direction: input.direction, mode: state.mode, phase: state.phase, payload: { code: 'DEGRADED' }, version: state.version }], outcome: { type: 'REJECTED', code: 'DEGRADED', reason: 'Junction is degraded' } }
    if (state.mode === 'EMERGENCY') return { state, effects: [{ type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'COMMAND_REJECTED', direction: input.direction, mode: state.mode, phase: state.phase, payload: { code: 'EMERGENCY_ACTIVE' }, version: state.version }], outcome: { type: 'REJECTED', code: 'EMERGENCY_ACTIVE', reason: 'Emergency vehicle active' } }
    if (state.phase === 'YELLOW_NS' || state.phase === 'YELLOW_EW' || state.phase === 'ALL_RED') return { state, effects: [{ type: 'WRITE_AUDIT', junctionId: state.junctionId, eventType: 'COMMAND_REJECTED', direction: input.direction, mode: state.mode, phase: state.phase, payload: { code: 'TRANSITION_IN_PROGRESS' }, version: state.version }], outcome: { type: 'REJECTED', code: 'TRANSITION_IN_PROGRESS', reason: 'Clearance transition in progress' } }
    if (!['NORTH', 'SOUTH', 'EAST', 'WEST'].includes(input.direction)) return { state, effects: [], outcome: { type: 'REJECTED', code: 'INVALID_DIRECTION', reason: 'Invalid direction' } }
    const duration = Math.min(Math.max(input.durationMs, 0), config.manualMaximumMs) || config.manualDefaultMs
    const axis = axisOf(input.direction)
    const manual = { axis, direction: input.direction, expiresAt: now + duration, remainingMs: duration, originalDurationMs: duration }
    const manualState = { ...state, mode: 'MANUAL' as const, manualOverride: manual, suspendedManualOverride: null, version: state.version + 1 }
    if (state.phase === 'GREEN_NS' || state.phase === 'GREEN_EW') {
      const correctPhase = axis === 'NS' ? 'GREEN_NS' : 'GREEN_EW'
      if (state.phase === correctPhase) {
        const next = withCommand({ ...manualState, activeAxis: axis, phaseStartedAt: now }, now, config, signalsForPhase(correctPhase), correctPhase, now + duration)
        assertInvariants(next.state)
        return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
      const yellowPhase = state.phase === 'GREEN_NS' ? 'YELLOW_NS' : 'YELLOW_EW'
      const next = withCommand({ ...manualState, pendingNextAxis: axis }, now, config, signalsForPhase(yellowPhase), yellowPhase, now + config.yellowMs)
      assertInvariants(next.state)
      return { ...next, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
  }

  if (input.type === 'RETURN_TO_AUTOMATIC') {
    if (state.mode === 'AUTOMATIC') return { state, effects: [], outcome: { type: 'ACCEPTED', stateChanged: false } }
    if (state.mode === 'DEGRADED') return { state, effects: [], outcome: { type: 'REJECTED', code: 'DEGRADED', reason: 'Recovery required' } }
    const next = { ...state, mode: 'AUTOMATIC' as const, manualOverride: null, suspendedManualOverride: null, emergency: null, version: state.version + 1 }
    if (next.phase === 'GREEN_NS' || next.phase === 'GREEN_EW') {
      const yellow = next.phase === 'GREEN_NS' ? 'YELLOW_NS' : 'YELLOW_EW'
      const result = withCommand(next, now, config, signalsForPhase(yellow), yellow, now + config.yellowMs)
      assertInvariants(result.state)
      return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
    }
    assertInvariants(next)
    return { state: next, effects: [], outcome: { type: 'ACCEPTED', stateChanged: true } }
  }

  if (input.type === 'VEHICLE_ARRIVED' || input.type === 'VEHICLE_CLEARED') {
    const telemetry = applyTelemetry(state, telemetryInput(input) as TelemetryEvent, now)
    let next = telemetry.state
    if (state.mode !== 'DEGRADED' && telemetry.outcome.type === 'ACCEPTED' && input.type === 'VEHICLE_ARRIVED' && input.vehicleType === 'EMERGENCY') {
      if (state.mode === 'MANUAL') next = { ...next, suspendedManualOverride: suspendManual(state) }
      const activeEmergency = state.mode === 'EMERGENCY' ? state.emergency : null
      const emergencyDirection = activeEmergency?.direction ?? input.direction
      const emergencyAxis = axisOf(emergencyDirection)
      next = {
        ...next,
        mode: 'EMERGENCY',
        emergency: {
          direction: emergencyDirection,
          vehicleIds: Object.values(next.vehicles).filter((vehicle) => vehicle.vehicleType === 'EMERGENCY').map((vehicle) => vehicle.vehicleId),
          suspendedManual: state.manualOverride ? { ...state.manualOverride } : state.suspendedManualOverride,
          startedAt: activeEmergency?.startedAt ?? now,
        },
        manualOverride: null,
        pendingNextAxis: emergencyAxis,
        version: next.version + 1,
      }
      if (next.phase === `GREEN_${emergencyAxis}` as JunctionState['phase']) {
        const deadline = now + Math.max(config.minimumGreenMs, config.maximumGreenMs)
        const result = withCommand(next, now, config, signalsForPhase(`GREEN_${emergencyAxis}` as 'GREEN_NS' | 'GREEN_EW'), `GREEN_${emergencyAxis}` as 'GREEN_NS' | 'GREEN_EW', deadline)
        assertInvariants(result.state)
        return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
      if (next.phase === 'GREEN_NS' || next.phase === 'GREEN_EW') {
        const yellow = next.phase === 'GREEN_NS' ? 'YELLOW_NS' : 'YELLOW_EW'
        const result = withCommand(next, now, config, signalsForPhase(yellow), yellow, now + config.yellowMs)
        assertInvariants(result.state)
        return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
      if (next.phase === 'YELLOW_NS' || next.phase === 'YELLOW_EW' || next.phase === 'ALL_RED') {
        assertInvariants(next)
        return { state: next, effects: [], outcome: { type: 'ACCEPTED', stateChanged: true } }
      }
    }
    if (telemetry.outcome.type === 'ACCEPTED' && input.type === 'VEHICLE_CLEARED') {
      const remainingEmergencies = Object.values(next.vehicles).filter((vehicle) => vehicle.vehicleType === 'EMERGENCY')
      if (next.mode === 'EMERGENCY' && next.emergency) {
        const activeDirectionStillWaiting = remainingEmergencies.some((vehicle) => vehicle.direction === next.emergency?.direction)
        const nextEmergency = [...remainingEmergencies].sort((a, b) => a.arrivedAt - b.arrivedAt)[0]
        next = {
          ...next,
          emergency: {
            ...next.emergency,
            direction: activeDirectionStillWaiting ? next.emergency.direction : nextEmergency?.direction ?? next.emergency.direction,
            vehicleIds: remainingEmergencies.map((vehicle) => vehicle.vehicleId),
          },
        }
      }
      if (next.mode === 'EMERGENCY' && remainingEmergencies.length === 0) {
        const elapsed = now - (next.phaseStartedAt ?? now)
        if (elapsed >= config.minimumGreenMs) {
          const restored = restoreManualAfterEmergency(next, now)
          const result = withCommand(restored, now, config, allRed(), 'ALL_RED', now + config.allRedMs)
          assertInvariants(result.state)
          return { ...result, outcome: { type: 'ACCEPTED', stateChanged: true } }
        }
      }
    }
    const changed = next.version !== state.version || telemetry.outcome.type === 'ACCEPTED'
    if (telemetry.outcome.type === 'ACCEPTED' && next.version === state.version) {
      next = { ...next, version: state.version + 1 }
    }
    assertInvariants(next)
    const effects: Effect[] = telemetry.outcome.type === 'OUT_OF_ORDER_IGNORED'
      ? [{
          type: 'WRITE_AUDIT',
          junctionId: state.junctionId,
          eventType: 'OUT_OF_ORDER_IGNORED',
          direction: input.direction,
          mode: state.mode,
          phase: state.phase,
          payload: { vehicleId: input.vehicleId, sequenceNo: input.sequenceNo, reason: telemetry.outcome.reason },
          version: state.version,
        }]
      : []
    return { state: next, effects, outcome: telemetry.outcome.type === 'OUT_OF_ORDER_IGNORED' ? { type: 'IGNORED', reason: telemetry.outcome.reason } : { type: 'ACCEPTED', stateChanged: changed } }
  }

  return { state, effects: [], outcome: { type: 'IGNORED', reason: 'unsupported input' } }
}

export function step(state: JunctionState, input: DomainInput, now: number, config: JunctionConfig): StepResult {
  const result = stepInternal(state, input, now, config)
  assertInvariants(result.state)
  if (state.phase !== result.state.phase && !isTransitionAllowed(state.phase, result.state.phase)) {
    throw new Error(`Illegal phase transition: ${state.phase} -> ${result.state.phase}`)
  }
  return result
}
