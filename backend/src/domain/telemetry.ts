import type { AxisGroup, JunctionState, TelemetryEvent } from './types.js'
import { axisOf } from './transitions.js'

export type TelemetryOutcome = { type: 'ACCEPTED' } | { type: 'DUPLICATE' } | { type: 'OUT_OF_ORDER_IGNORED'; reason: string }

export function applyTelemetry(state: JunctionState, event: TelemetryEvent, now: number): { state: JunctionState; outcome: TelemetryOutcome } {
  const tombstone = state.tombstones[event.vehicleId]
  const lastSequence = state.lastSequences[event.vehicleId]
  if (event.type === 'VEHICLE_ARRIVED') {
    if (tombstone && event.sequenceNo <= tombstone.sequenceNo) {
      return { state, outcome: { type: 'OUT_OF_ORDER_IGNORED', reason: 'cleared_before_arrived' } }
    }
    if (lastSequence !== undefined && event.sequenceNo <= lastSequence) {
      return { state, outcome: { type: 'OUT_OF_ORDER_IGNORED', reason: 'stale_sequence' } }
    }
  }
  if (event.type === 'VEHICLE_CLEARED') {
    if (lastSequence !== undefined && event.sequenceNo <= lastSequence) {
      return { state, outcome: { type: 'OUT_OF_ORDER_IGNORED', reason: 'stale_sequence' } }
    }
    if (state.vehicles[event.vehicleId]) {
      const vehicles = { ...state.vehicles }
      delete vehicles[event.vehicleId]
      return { state: { ...state, vehicles, lastSequences: { ...state.lastSequences, [event.vehicleId]: event.sequenceNo } }, outcome: { type: 'ACCEPTED' } }
    }
    const tombstones = { ...state.tombstones, [event.vehicleId]: { sequenceNo: event.sequenceNo, seenAt: now } }
    const entries = Object.entries(tombstones).sort((a, b) => b[1].seenAt - a[1].seenAt).slice(0, 1000)
    return { state: { ...state, tombstones: Object.fromEntries(entries), lastSequences: { ...state.lastSequences, [event.vehicleId]: event.sequenceNo } }, outcome: { type: 'ACCEPTED' } }
  }
  const vehicles = { ...state.vehicles, [event.vehicleId]: { vehicleId: event.vehicleId, vehicleType: event.vehicleType, direction: event.direction, arrivedAt: now, sequenceNo: event.sequenceNo } }
  const tombstones = { ...state.tombstones }
  delete tombstones[event.vehicleId]
  return { state: { ...state, vehicles, tombstones, lastSequences: { ...state.lastSequences, [event.vehicleId]: event.sequenceNo } }, outcome: { type: 'ACCEPTED' } }
}

export function getQueueCounts(state: JunctionState): Record<'NORTH' | 'SOUTH' | 'EAST' | 'WEST', number> {
  const counts = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 }
  for (const vehicle of Object.values(state.vehicles)) counts[vehicle.direction] += 1
  return counts
}

export function getMaximumWait(state: JunctionState, axis: AxisGroup, now: number): number {
  const waits = Object.values(state.vehicles).filter((vehicle) => axisOf(vehicle.direction) === axis).map((vehicle) => Math.max(0, now - vehicle.arrivedAt))
  return waits.length ? Math.max(...waits) : 0
}
