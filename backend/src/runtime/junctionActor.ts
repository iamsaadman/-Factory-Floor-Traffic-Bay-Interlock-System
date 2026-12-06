import type { DomainInput, Effect, JunctionState } from '../domain/types.js'
import { step } from '../domain/engine.js'
import type { JunctionConfig } from '../domain/types.js'
import { JunctionRepo, ConcurrencyError } from '../persistence/junctionRepo.js'
import { AuditRepo } from '../persistence/auditRepo.js'
import { EventRepo } from '../persistence/eventRepo.js'
import { runInTransaction } from '../persistence/unitOfWork.js'
import type { SqliteDatabase } from '../persistence/db.js'
import type { EffectExecutor } from './effectExecutor.js'

export class JunctionActor {
  private tail: Promise<unknown> = Promise.resolve()
  private cache: JunctionState
  constructor(
    private db: SqliteDatabase,
    private junctionId: string,
    private config: JunctionConfig,
    initialState: JunctionState,
    private junctionRepo: JunctionRepo,
    private auditRepo: AuditRepo,
    private eventRepo: EventRepo,
    private executor: EffectExecutor,
  ) { this.cache = initialState }
  getState(): JunctionState { return this.cache }
  enqueue(input: DomainInput): Promise<{ state: JunctionState; outcome: import('../domain/types.js').StepOutcome }> {
    const job = this.tail.then(async () => this.run(input))
    this.tail = job.catch(() => undefined)
    return job
  }
  private async run(input: DomainInput): Promise<{ state: JunctionState; outcome: import('../domain/types.js').StepOutcome }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const now = Date.now()
        if ((input.type === 'VEHICLE_ARRIVED' || input.type === 'VEHICLE_CLEARED') && this.eventRepo.hasEvent(input.eventId)) {
          return { state: this.cache, outcome: { type: 'DUPLICATE' } }
        }
        const loaded = this.junctionRepo.loadState(this.junctionId) ?? this.cache
        const result = step(loaded, input, now, this.config)
        runInTransaction(this.db, () => {
          if (result.state.version !== loaded.version) this.junctionRepo.saveStateOptimistic(this.junctionId, result.state, loaded.version, now)
          for (const effect of result.effects) {
            if (effect.type === 'WRITE_AUDIT') this.auditRepo.append({ junctionId: effect.junctionId, timestamp: now, eventType: effect.eventType, direction: effect.direction, mode: effect.mode, phase: effect.phase, payload: effect.payload, version: effect.version })
          }
          if (input.type === 'VEHICLE_ARRIVED' || input.type === 'VEHICLE_CLEARED') {
            this.eventRepo.tryInsertEvent({ eventId: input.eventId, junctionId: this.junctionId, vehicleId: input.vehicleId, eventType: input.type, sequenceNo: input.sequenceNo, receivedAt: now, outcome: result.outcome.type })
          }
        })
        this.cache = result.state
        await this.executor.execute(this.junctionId, result.effects)
        return { state: result.state, outcome: result.outcome }
      } catch (error) {
        if (error instanceof ConcurrencyError && attempt === 0) continue
        throw error
      }
    }
    throw new Error('Actor retry exhausted')
  }
}