import type { AxisGroup, Direction, JunctionConfig, JunctionState, ManualOverride } from './types.js'
import { axisOf } from './transitions.js'

export function suspendManual(state: JunctionState): ManualOverride | null {
  return state.manualOverride ? { ...state.manualOverride } : null
}

export function emergencyAxis(state: JunctionState, direction: Direction): AxisGroup {
  return axisOf(direction)
}

export function restoreManualAfterEmergency(state: JunctionState, now: number): JunctionState {
  const suspended = state.suspendedManualOverride
  if (suspended && suspended.expiresAt > now) {
    return { ...state, mode: 'MANUAL', manualOverride: { ...suspended, remainingMs: Math.max(0, suspended.expiresAt - now) }, suspendedManualOverride: null }
  }
  return { ...state, mode: 'AUTOMATIC', manualOverride: null, suspendedManualOverride: null }
}
