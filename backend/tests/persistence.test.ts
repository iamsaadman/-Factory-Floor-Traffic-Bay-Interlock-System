import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/persistence/db.js'
import { JunctionRepo, ConcurrencyError } from '../src/persistence/junctionRepo.js'
import { EventRepo } from '../src/persistence/eventRepo.js'
import { AuditRepo } from '../src/persistence/auditRepo.js'
import { createConfig } from '../src/domain/config.js'
import { createInitialState } from '../src/domain/engine.js'
import { runInTransaction } from '../src/persistence/unitOfWork.js'

describe('sqlite persistence', () => {
  it('rejects duplicate event ids and stale versions', () => {
    const db = openDatabase(':memory:')
    const config = createConfig('junction-a')
    const state = createInitialState(config, 100)
    const junctions = new JunctionRepo(db)
    junctions.create({ id: 'junction-a', name: 'A', config, createdAt: 100 })
    junctions.createInitialState(state, 100)
    const events = new EventRepo(db)
    const event = { eventId: 'e1', junctionId: 'junction-a', vehicleId: 'v1', eventType: 'VEHICLE_ARRIVED', sequenceNo: 1, receivedAt: 100, outcome: 'ACCEPTED' }
    expect(events.tryInsertEvent(event)).toBe(true)
    expect(events.tryInsertEvent(event)).toBe(false)
    expect(() => junctions.saveStateOptimistic('junction-a', { ...state, version: 2 }, 1, 200)).toThrow(ConcurrencyError)
    db.close()
  })
  it('keeps audit append-only and rolls back transactions', () => {
    const db = openDatabase(':memory:')
    const audit = new AuditRepo(db)
    const repo = new JunctionRepo(db)
    const config = createConfig('junction-a')
    const state = createInitialState(config, 1)
    repo.create({ id: 'junction-a', name: 'A', config, createdAt: 1 })
    repo.createInitialState(state, 1)
    audit.append({ junctionId: 'junction-a', timestamp: 1, eventType: 'TEST', direction: null, mode: 'AUTOMATIC', phase: 'ALL_RED', payload: {}, version: 0 })
    expect(() => db.prepare('UPDATE audit_log SET event_type = ?').run('X')).toThrow()
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow()
    expect(() => runInTransaction(db, () => {
      db.prepare('INSERT INTO processed_events(event_id, junction_id, vehicle_id, event_type, sequence_no, received_at, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)').run('e', 'junction-a', 'v', 'TEST', 1, 1, 'X')
      throw new Error('rollback')
    })).toThrow('rollback')
    expect(db.prepare('SELECT COUNT(*) AS count FROM processed_events').get()).toEqual({ count: 0 })
    db.close()
  })
})
