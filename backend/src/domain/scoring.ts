import type { AxisGroup, JunctionConfig, JunctionState, VehicleType } from './types.js'
import { VEHICLE_PRIORITY } from './types.js'
import { axisOf } from './transitions.js'

export const SCORING_WEIGHTS = { priority: VEHICLE_PRIORITY, queueMultiplier: 2, waitMultiplier: 0.5, starvationBonus: 50, starvationThresholdSeconds: 60 } as const

export function getQueueCounts(state: JunctionState): Record<'NORTH' | 'SOUTH' | 'EAST' | 'WEST', number> {
  const counts = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 }
  for (const vehicle of Object.values(state.vehicles)) counts[vehicle.direction] += 1
  return counts
}

/** Score = priority weight * vehicle count + 2 * queue size + 0.5 * max wait seconds + 50 if wait > 60s. */
export function computeAxisScore(state: JunctionState, axis: AxisGroup, now: number, _config: JunctionConfig): number {
  const vehicles = Object.values(state.vehicles).filter((vehicle) => axisOf(vehicle.direction) === axis)
  let prioritySum = 0
  let maximumWaitSeconds = 0
  for (const vehicle of vehicles) {
    prioritySum += VEHICLE_PRIORITY[vehicle.vehicleType] * 1
    maximumWaitSeconds = Math.max(maximumWaitSeconds, Math.max(0, (now - vehicle.arrivedAt) / 1000))
  }
  const queueSize = vehicles.length
  const starvationBonus = maximumWaitSeconds > SCORING_WEIGHTS.starvationThresholdSeconds ? SCORING_WEIGHTS.starvationBonus : 0
  return prioritySum + 2 * queueSize + 0.5 * maximumWaitSeconds + starvationBonus
}

export function chooseNextAxis(state: JunctionState, now: number, config: JunctionConfig): { axis: AxisGroup; reason: string; scores: Record<AxisGroup, number> } {
  const elapsed = state.phaseStartedAt === 0 ? 0 : now - state.phaseStartedAt
  const nsVehicles = Object.values(state.vehicles).some((vehicle) => axisOf(vehicle.direction) === 'NS')
  const ewVehicles = Object.values(state.vehicles).some((vehicle) => axisOf(vehicle.direction) === 'EW')
  if (elapsed < config.minimumGreenMs && state.phase.startsWith('GREEN')) {
    return { axis: state.activeAxis, reason: 'minimum_green', scores: { NS: computeAxisScore(state, 'NS', now, config), EW: computeAxisScore(state, 'EW', now, config) } }
  }
  if (elapsed >= config.maximumGreenMs) {
    if (state.activeAxis === 'NS' && ewVehicles) return { axis: 'EW', reason: 'maximum_green', scores: { NS: computeAxisScore(state, 'NS', now, config), EW: computeAxisScore(state, 'EW', now, config) } }
    if (state.activeAxis === 'EW' && nsVehicles) return { axis: 'NS', reason: 'maximum_green', scores: { NS: computeAxisScore(state, 'NS', now, config), EW: computeAxisScore(state, 'EW', now, config) } }
  }
  const scores = { NS: computeAxisScore(state, 'NS', now, config), EW: computeAxisScore(state, 'EW', now, config) }
  if (scores.NS !== scores.EW) {
    return { axis: scores.NS > scores.EW ? 'NS' : 'EW', reason: 'score', scores }
  }
  const longest = (axis: AxisGroup) => {
    const times = Object.values(state.vehicles).filter((vehicle) => axisOf(vehicle.direction) === axis).map((vehicle) => vehicle.arrivedAt)
    return times.length ? Math.min(...times) : Number.MAX_SAFE_INTEGER
  }
  const nsWait = longest('NS')
  const ewWait = longest('EW')
  if (nsWait !== ewWait) return { axis: nsWait < ewWait ? 'NS' : 'EW', reason: 'longest_wait', scores }
  return { axis: 'NS', reason: 'tie_NS', scores }
}
