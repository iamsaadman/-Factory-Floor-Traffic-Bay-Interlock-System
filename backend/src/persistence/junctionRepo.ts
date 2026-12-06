import type { JunctionConfig, JunctionState } from '../domain/types.js'
import type { SqliteDatabase } from './db.js'

export class ConcurrencyError extends Error {
  constructor(junctionId: string) { super(`Concurrent update rejected for junction ${junctionId}`) }
}
export interface JunctionRecord { id: string; name: string; config: JunctionConfig; createdAt: number }

export class JunctionRepo {
  constructor(private db: SqliteDatabase) {}
  create(record: JunctionRecord): void {
    this.db.prepare('INSERT INTO junctions(id, name, config, created_at) VALUES (?, ?, ?, ?)').run(record.id, record.name, JSON.stringify(record.config), record.createdAt)
  }
  get(id: string): JunctionRecord | null {
    const row = this.db.prepare('SELECT * FROM junctions WHERE id = ?').get(id) as { id: string; name: string; config: string; created_at: number } | undefined
    return row ? { id: row.id, name: row.name, config: JSON.parse(row.config) as JunctionConfig, createdAt: row.created_at } : null
  }
  list(): JunctionRecord[] {
    const rows = this.db.prepare('SELECT * FROM junctions ORDER BY created_at').all() as Array<{ id: string; name: string; config: string; created_at: number }>
    return rows.map((row) => ({ id: row.id, name: row.name, config: JSON.parse(row.config) as JunctionConfig, createdAt: row.created_at }))
  }
  loadState(junctionId: string): JunctionState | null {
    const row = this.db.prepare('SELECT serialized_state FROM junction_state WHERE junction_id = ?').get(junctionId) as { serialized_state: string } | undefined
    return row ? JSON.parse(row.serialized_state) as JunctionState : null
  }
  saveStateOptimistic(junctionId: string, state: JunctionState, expectedVersion: number, now: number): void {
    const current = this.db.prepare('SELECT version FROM junction_state WHERE junction_id = ?').get(junctionId) as { version: number } | undefined
    if (!current || current.version !== expectedVersion) throw new ConcurrencyError(junctionId)
    const result = this.db.prepare('UPDATE junction_state SET version = ?, serialized_state = ?, updated_at = ? WHERE junction_id = ? AND version = ?')
      .run(state.version, JSON.stringify(state), now, junctionId, expectedVersion)
    if (result.changes !== 1) throw new ConcurrencyError(junctionId)
  }
  createInitialState(state: JunctionState, now: number): void {
    this.db.prepare('INSERT INTO junction_state(junction_id, version, serialized_state, updated_at) VALUES (?, ?, ?, ?)').run(state.junctionId, state.version, JSON.stringify(state), now)
  }
}