import type { JunctionActor } from './junctionActor.js'

export class TimerScheduler {
  private timers = new Map<string, NodeJS.Timeout>()
  private safetyTimers = new Map<string, NodeJS.Timeout>()
  constructor(private actors: () => Map<string, JunctionActor>) {}
  schedule(junctionId: string, deadline: number): void {
    const old = this.timers.get(junctionId)
    if (old) clearTimeout(old)
    const delay = Math.max(0, deadline - Date.now())
    const timer = setTimeout(() => {
      this.actors().get(junctionId)?.enqueue({ type: 'TICK' })
    }, delay)
    this.timers.set(junctionId, timer)
  }
  startSafetyTick(junctionId: string): void {
    if (this.safetyTimers.has(junctionId)) return
    const timer = setInterval(() => {
      this.actors().get(junctionId)?.enqueue({ type: 'TICK' })
    }, 1000)
    this.safetyTimers.set(junctionId, timer)
  }
  clearAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    for (const timer of this.safetyTimers.values()) clearInterval(timer)
  }
}