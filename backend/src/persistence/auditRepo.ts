import type { Direction, Mode, Phase } from '../domain/types.js'
import type { SqliteDatabase } from './db.js'

export interface AuditFilters { eventType?: string; direction?: Direction; mode?: Mode; from?: number; to?: number; limit?: number; offset?: number }
export interface AuditRow { id: number; junctionId: string; timestamp: number; eventType: string; direction: Direction | null; mode: Mode; phase: Phase; payload: Record<string, unknown>; version: number }

export class AuditRepo {
  constructor(private db: SqliteDatabase) {}
  append(row: Omit<AuditRow, 'id'>): void {
    this.db.prepare('INSERT INTO audit_log(junction_id, timestamp, event_type, direction, mode, phase, payload, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      row.junctionId, row.timestamp, row.eventType, row.direction, row.mode, row.phase, JSON.stringify(row.payload), row.version,
    )
  }
  query(junctionId: string, filters: AuditFilters = {}): { rows: AuditRow[]; total: number } {
    const clauses = ['junction_id = ?']; const params: unknown[] = [junctionId]
    if (filters.eventType) { clauses.push('event_type = ?'); params.push(filters.eventType) }
    if (filters.direction) { clauses.push('direction = ?'); params.push(filters.direction) }
    if (filters.mode) { clauses.push('mode = ?'); params.push(filters.mode) }
    if (filters.from !== undefined) { clauses.push('timestamp >= ?'); params.push(filters.from) }
    if (filters.to !== undefined) { clauses.push('timestamp <= ?'); params.push(filters.to) }
    const where = clauses.join(' AND ')
    const count = this.db.prepare(`SELECT COUNT(*) AS count FROM audit_log WHERE ${where}`).get(...params) as { count: number }
    const limit = Math.min(filters.limit ?? 100, 1000); const offset = filters.offset ?? 0
    const rows = this.db.prepare(`SELECT * FROM audit_log WHERE ${where} ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as Array<{ id: number; junction_id: string; timestamp: number; event_type: string; direction: Direction | null; mode: Mode; phase: Phase; payload: string; version: number }>
    return { total: count.count, rows: rows.map((row) => ({ id: row.id, junctionId: row.junction_id, timestamp: row.timestamp, eventType: row.event_type, direction: row.direction, mode: row.mode, phase: row.phase, payload: JSON.parse(row.payload) as Record<string, unknown>, version: row.version })) }
  }
}