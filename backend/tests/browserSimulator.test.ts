import { afterEach, describe, expect, it } from 'vitest'
import { createBrowserApi } from '../../frontend/src/api/browserStore.js'

function createMemoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

describe('browser-only simulator', () => {
  const adapters: Array<ReturnType<typeof createBrowserApi>> = []

  afterEach(() => {
    for (const adapter of adapters.splice(0)) adapter.dispose()
  })

  it('persists telemetry and deduplicates event IDs across reloads', async () => {
    const storage = createMemoryStorage()
    let now = 1000
    const first = createBrowserApi(storage, () => now++)
    adapters.push(first)
    const event = {
      event_id: 'page-event-1',
      vehicle_id: 'truck-1',
      vehicle_type: 'TRUCK',
      direction: 'NORTH' as const,
      sequence_no: 1,
      timestamp: 1000,
      type: 'VEHICLE_ARRIVED' as const,
    }

    const initial = await first.telemetry('junction-a', event)
    expect(initial.duplicate).toBe(false)
    expect(initial.state.queues.NORTH).toBe(1)

    first.dispose()
    const reloaded = createBrowserApi(storage, () => now++)
    adapters.push(reloaded)
    const duplicate = await reloaded.telemetry('junction-a', event)
    const history = await reloaded.history('junction-a')

    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.state.queues.NORTH).toBe(1)
    expect(history.rows.filter((row) => row.eventType === 'VEHICLE_ARRIVED')).toHaveLength(1)
  })

  it('serializes concurrent events and ignores stale vehicle sequences', async () => {
    const api = createBrowserApi(createMemoryStorage(), () => 2000)
    adapters.push(api)
    const responses = await Promise.all(Array.from({ length: 20 }, (_, index) => api.telemetry('junction-a', {
      event_id: `parallel-${index}`,
      vehicle_id: `vehicle-${index}`,
      vehicle_type: 'FORKLIFT',
      direction: index % 2 === 0 ? 'EAST' : 'WEST',
      sequence_no: 1,
      timestamp: 2000,
      type: 'VEHICLE_ARRIVED',
    })))
    const stale = await api.telemetry('junction-a', {
      event_id: 'stale-event',
      vehicle_id: 'vehicle-0',
      vehicle_type: 'FORKLIFT',
      direction: 'EAST',
      sequence_no: 0,
      timestamp: 2001,
      type: 'VEHICLE_ARRIVED',
    })
    const state = await api.state('junction-a')

    expect(responses.every((response) => !response.duplicate)).toBe(true)
    expect(stale.outcome).toMatchObject({ type: 'IGNORED', reason: 'stale_sequence' })
    expect(state.queues.EAST + state.queues.WEST).toBe(20)
  })
})
