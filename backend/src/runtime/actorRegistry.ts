import type { SqliteDatabase } from '../persistence/db.js'
import { JunctionRepo } from '../persistence/junctionRepo.js'
import { AuditRepo } from '../persistence/auditRepo.js'
import { EventRepo } from '../persistence/eventRepo.js'
import { JunctionActor } from './junctionActor.js'
import { createInitialState } from '../domain/engine.js'
import { createConfig } from '../domain/config.js'
import type { JunctionConfig } from '../domain/types.js'
import type { EffectExecutor } from './effectExecutor.js'

export class ActorRegistry {
  private actors = new Map<string, JunctionActor>()
  constructor(private db: SqliteDatabase, private executor: EffectExecutor) {}
  getOrCreate(id: string, name = id, configOverrides: Partial<JunctionConfig> = {}): JunctionActor {
    const existing = this.actors.get(id)
    if (existing) return existing
    const junctionRepo = new JunctionRepo(this.db)
    const auditRepo = new AuditRepo(this.db)
    const eventRepo = new EventRepo(this.db)
    let record = junctionRepo.get(id)
    if (!record) {
      const config = createConfig(id, configOverrides)
      junctionRepo.create({ id, name, config, createdAt: Date.now() })
      const state = createInitialState(config, Date.now())
      junctionRepo.createInitialState(state, Date.now())
      auditRepo.append({ junctionId: id, timestamp: Date.now(), eventType: 'JUNCTION_CREATED', direction: null, mode: state.mode, phase: state.phase, payload: { name }, version: state.version })
      record = { id, name, config, createdAt: Date.now() }
    }
    const state = junctionRepo.loadState(id) ?? createInitialState(record.config, Date.now())
    const actor = new JunctionActor(this.db, id, record.config, state, junctionRepo, auditRepo, eventRepo, this.executor)
    this.actors.set(id, actor)
    return actor
  }
  list(): JunctionActor[] { return [...this.actors.values()] }
  get(id: string): JunctionActor | undefined { return this.actors.get(id) }
  actorMap(): Map<string, JunctionActor> { return this.actors }
}