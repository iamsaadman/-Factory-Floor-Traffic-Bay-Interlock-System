import type { JunctionState, AxisGroup } from './types.js'
import { TRANSITION_TABLE } from './transitions.js'

export class InvariantViolation extends Error {}

export function isTransitionAllowed(from: JunctionState['phase'], to: JunctionState['phase']): boolean {
  if (from === 'GREEN_NS' && to === 'GREEN_NS') return false
  if (from === 'GREEN_EW' && to === 'GREEN_EW') return false
  return TRANSITION_TABLE[from].includes(to)
}

export function assertInvariants(state: JunctionState): void {
  for (const key of ['desiredSignals', 'actualSignals'] as const) {
    const ns = state[key].NORTH === 'GREEN' || state[key].SOUTH === 'GREEN'
    const ew = state[key].EAST === 'GREEN' || state[key].WEST === 'GREEN'
    if (ns && ew) throw new InvariantViolation(`Conflicting green signals in ${key}`)
  }
  for (const vehicle of Object.values(state.vehicles)) {
    if (!vehicle || !vehicle.direction) throw new InvariantViolation('Invalid vehicle count state')
  }
  if (state.version < 0) throw new InvariantViolation('Negative state version')
  if (state.mode === 'DEGRADED' && state.phase !== 'FAIL_SAFE_RED') {
    throw new InvariantViolation('DEGRADED mode must use FAIL_SAFE_RED')
  }
}
