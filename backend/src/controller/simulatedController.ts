import type { ControllerAdapter } from './controllerAdapter.js'
import type { Signals } from '../domain/types.js'

export type ControllerBehaviour = 'NORMAL' | 'MANUAL_MODE' | 'OFFLINE' | 'NACK_NEXT' | 'DELAYED'

export class SimulatedController implements ControllerAdapter {
  private behaviours = new Map<string, ControllerBehaviour>()
  private delayedMs = new Map<string, number>()
  private nackNext = new Set<string>()
  private callback: ((junctionId: string, commandId: string, result: 'ACK' | 'NACK' | 'OFFLINE') => void) | null = null
  setBehaviour(junctionId: string, behaviour: ControllerBehaviour, delayMs = 200): void {
    this.behaviours.set(junctionId, behaviour)
    this.delayedMs.set(junctionId, delayMs)
  }
  registerCallback(callback: (junctionId: string, commandId: string, result: 'ACK' | 'NACK' | 'OFFLINE') => void): void { this.callback = callback }
  getStatus(junctionId: string): 'ONLINE' | 'OFFLINE' | 'UNKNOWN' { return this.behaviours.get(junctionId) === 'OFFLINE' ? 'OFFLINE' : 'ONLINE' }
  async send(junctionId: string, commandId: string, _signals: Signals): Promise<void> {
    const behaviour = this.behaviours.get(junctionId) ?? 'NORMAL'
    if (behaviour === 'OFFLINE') return
    if (behaviour === 'MANUAL_MODE') return
    if (behaviour === 'NACK_NEXT') {
      this.nackNext.delete(junctionId)
      setTimeout(() => this.callback?.(junctionId, commandId, 'NACK'), 50)
      return
    }
    const delay = behaviour === 'DELAYED' ? (this.delayedMs.get(junctionId) ?? 200) : 200
    setTimeout(() => this.callback?.(junctionId, commandId, 'ACK'), delay)
  }
  manualAck(junctionId: string, commandId: string, result: 'ACK' | 'NACK' | 'OFFLINE' = 'ACK'): void {
    this.callback?.(junctionId, commandId, result)
  }
}