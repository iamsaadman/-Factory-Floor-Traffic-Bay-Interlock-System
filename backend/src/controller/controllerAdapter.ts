import type { Signals } from '../domain/types.js'

export interface ControllerAdapter {
  send(junctionId: string, commandId: string, signals: Signals): Promise<void>
  getStatus(junctionId: string): 'ONLINE' | 'OFFLINE' | 'UNKNOWN'
}