export type Direction = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST'
export type AxisGroup = 'NS' | 'EW'
export type SignalColor = 'RED' | 'YELLOW' | 'GREEN'
export type Signals = Record<Direction, SignalColor>
export type Phase = 'GREEN_NS' | 'GREEN_EW' | 'YELLOW_NS' | 'YELLOW_EW' | 'ALL_RED' | 'FAIL_SAFE_RED'
export type Mode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED'
export type VehicleType = 'EMERGENCY' | 'TRUCK' | 'FORKLIFT' | 'EMPLOYEE_VEHICLE'
export const VEHICLE_PRIORITY: Record<VehicleType, number> = {
  EMERGENCY: 100, TRUCK: 5, FORKLIFT: 3, EMPLOYEE_VEHICLE: 1,
}

export interface VehicleRecord {
  vehicleId: string
  vehicleType: VehicleType
  direction: Direction
  arrivedAt: number
  sequenceNo: number
}

export interface JunctionConfig {
  junctionId: string
  yellowMs: number
  allRedMs: number
  minimumGreenMs: number
  maximumGreenMs: number
  manualDefaultMs: number
  manualMaximumMs: number
  acknowledgementTimeoutMs: number
}

export interface ManualOverride {
  axis: AxisGroup
  direction: Direction
  expiresAt: number
  remainingMs: number
  originalDurationMs: number
}

export interface EmergencyDetails {
  direction: Direction
  vehicleIds: string[]
  suspendedManual: ManualOverride | null
  startedAt: number
}

export interface PendingCommand {
  commandId: string
  sentAt: number
  deadline: number
  targetSignals: Signals
}

export interface Tombstone {
  sequenceNo: number
  seenAt: number
}

export interface JunctionState {
  junctionId: string
  version: number
  mode: Mode
  phase: Phase
  activeAxis: AxisGroup
  desiredSignals: Signals
  actualSignals: Signals
  phaseStartedAt: number
  phaseDeadlineAt: number
  pendingNextAxis: AxisGroup | null
  pendingCommand: PendingCommand | null
  manualOverride: ManualOverride | null
  suspendedManualOverride: ManualOverride | null
  emergency: EmergencyDetails | null
  vehicles: Record<string, VehicleRecord>
  tombstones: Record<string, Tombstone>
  lastSequences: Record<string, number>
  controllerStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'
  degradedReason: string | null
  lastTransitionAt: number
}

export type TelemetryEvent =
  | { eventId: string; type: 'VEHICLE_ARRIVED'; junctionId: string; vehicleId: string; vehicleType: VehicleType; direction: Direction; sequenceNo: number; timestamp: number }
  | { eventId: string; type: 'VEHICLE_CLEARED'; junctionId: string; vehicleId: string; vehicleType: VehicleType; direction: Direction; sequenceNo: number; timestamp: number }

export type DomainInput =
  | ({ type: 'VEHICLE_ARRIVED' } & TelemetryEvent)
  | ({ type: 'VEHICLE_CLEARED' } & TelemetryEvent)
  | { type: 'TICK' }
  | { type: 'MANUAL_GREEN_REQUEST'; direction: Direction; durationMs: number }
  | { type: 'RETURN_TO_AUTOMATIC' }
  | { type: 'CONTROLLER_ACK'; commandId: string; result: 'ACK' | 'NACK' | 'OFFLINE' }
  | { type: 'RECOVER_FROM_RESTART' }

export type Effect =
  | { type: 'SEND_TO_CONTROLLER'; junctionId: string; commandId: string; signals: Signals }
  | { type: 'WRITE_AUDIT'; junctionId: string; eventType: string; direction: Direction | null; mode: Mode; phase: Phase; payload: Record<string, unknown>; version: number }
  | { type: 'SCHEDULE_TICK'; junctionId: string; deadline: number }

export type StepOutcome =
  | { type: 'ACCEPTED'; stateChanged: boolean }
  | { type: 'REJECTED'; code: string; reason: string }
  | { type: 'DUPLICATE' }
  | { type: 'IGNORED'; reason: string }

export interface StepResult {
  state: JunctionState
  effects: Effect[]
  outcome: StepOutcome
}
