import type { ActorRegistry } from './actorRegistry.js'
import type { TimerScheduler } from './timerScheduler.js'

export async function recoverAll(registry: ActorRegistry, timers: TimerScheduler): Promise<void> {
  for (const actor of registry.list()) {
    const result = await actor.enqueue({ type: 'RECOVER_FROM_RESTART' })
    timers.schedule(actor.getState().junctionId, actor.getState().phaseDeadlineAt)
    timers.startSafetyTick(actor.getState().junctionId)
  }
}