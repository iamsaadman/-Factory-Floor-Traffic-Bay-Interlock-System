import type { SqliteDatabase } from './db.js'

export interface ProcessedEvent { eventId: string; junctionId: string; vehicleId: string; eventType: string; sequenceNo: number; receivedAt: number; outcome: string }
export class EventRepo {
  constructor(private db: SqliteDatabase) {}
  hasEvent(eventId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM processed_events WHERE event_id = ?').get(eventId))
  }
  tryInsertEvent(event: ProcessedEvent): boolean {
    try {
      this.db.prepare('INSERT INTO processed_events(event_id, junction_id, vehicle_id, event_type, sequence_no, received_at, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        event.eventId, event.junctionId, event.vehicleId, event.eventType, event.sequenceNo, event.receivedAt, event.outcome,
      )
      return true
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE')) return false
      throw error
    }
  }
}