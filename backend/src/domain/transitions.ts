import type { AxisGroup, Direction, Phase, SignalColor, Signals } from './types.js'

export const TRANSITION_TABLE: Record<Phase, readonly Phase[]> = {
  GREEN_NS: ['YELLOW_NS'],
  GREEN_EW: ['YELLOW_EW'],
  YELLOW_NS: ['ALL_RED'],
  YELLOW_EW: ['ALL_RED'],
  ALL_RED: ['GREEN_NS', 'GREEN_EW'],
  FAIL_SAFE_RED: ['ALL_RED', 'FAIL_SAFE_RED'],
}

export function axisOf(direction: Direction): AxisGroup {
  return direction === 'NORTH' || direction === 'SOUTH' ? 'NS' : 'EW'
}

export function oppositeAxis(axis: AxisGroup): AxisGroup {
  return axis === 'NS' ? 'EW' : 'NS'
}

export function signalsForPhase(phase: Phase, axis: AxisGroup = 'NS'): Signals {
  const red: SignalColor = 'RED'
  const green: SignalColor = 'GREEN'
  const yellow: SignalColor = 'YELLOW'
  if (phase === 'FAIL_SAFE_RED' || phase === 'ALL_RED') {
    return { NORTH: red, SOUTH: red, EAST: red, WEST: red }
  }
  if (phase === 'GREEN_NS') {
    return { NORTH: green, SOUTH: green, EAST: red, WEST: red }
  }
  if (phase === 'GREEN_EW') {
    return { NORTH: red, SOUTH: red, EAST: green, WEST: green }
  }
  if (phase === 'YELLOW_NS') {
    return { NORTH: yellow, SOUTH: yellow, EAST: red, WEST: red }
  }
  return { NORTH: red, SOUTH: red, EAST: yellow, WEST: yellow }
}
