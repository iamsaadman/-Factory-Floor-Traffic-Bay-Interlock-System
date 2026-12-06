import type { SqliteDatabase } from './db.js'
export function runInTransaction<T>(db: SqliteDatabase, work: () => T): T {
  return db.transaction(work)()
}