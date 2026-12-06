import type { Effect } from '../domain/types.js'
import type { ControllerAdapter } from '../controller/controllerAdapter.js'
import type { TimerScheduler } from './timerScheduler.js'

export class EffectExecutor {
  constructor(private controller: ControllerAdapter, private timers: TimerScheduler) {}
  async execute(junctionId: string, effects: Effect[]): Promise<void> {
    for (const effect of effects) {
      if (effect.type === 'SEND_TO_CONTROLLER') await this.controller.send(junctionId, effect.commandId, effect.signals)
      if (effect.type === 'SCHEDULE_TICK') this.timers.schedule(junctionId, effect.deadline)
    }
  }
}