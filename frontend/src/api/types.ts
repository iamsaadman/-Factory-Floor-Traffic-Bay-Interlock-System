export type Direction = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST'
export type SignalColor = 'RED' | 'YELLOW' | 'GREEN'
export type Signals = Record<Direction, SignalColor>
export interface JunctionState {
  junctionId: string
  version: number
  mode: 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED'
  phase: string
  desiredSignals: Signals
  actualSignals: Signals
  phaseDeadlineAt: number
  pendingCommand: { commandId: string } | null
  controllerStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'
  queues: Record<Direction, number>
  serverTime: number
}
