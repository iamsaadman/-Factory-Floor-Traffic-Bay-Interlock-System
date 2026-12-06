import { describe, expect, it, afterEach } from 'vitest'
import { createServer } from '../src/api/server.js'

describe('REST API', () => {
  it('allows GitHub Pages preflight requests and rejects unconfigured origins', async () => {
    const previousOrigins = process.env.CORS_ORIGINS
    delete process.env.CORS_ORIGINS
    const server = await createServer(':memory:')
    try {
      const allowed = await server.inject({
        method: 'OPTIONS',
        url: '/api/telemetry/events',
        headers: {
          origin: 'https://iamsaadman.github.io',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      })
      expect(allowed.headers['access-control-allow-origin']).toBe('https://iamsaadman.github.io')

      const rejected = await server.inject({
        method: 'OPTIONS',
        url: '/api/telemetry/events',
        headers: {
          origin: 'https://untrusted.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      })
      expect(rejected.headers['access-control-allow-origin']).toBeUndefined()
    } finally {
      await server.close()
      if (previousOrigins === undefined) delete process.env.CORS_ORIGINS
      else process.env.CORS_ORIGINS = previousOrigins
    }
  })

  it('health, validation, duplicate telemetry and unknown junction', async () => {
    const server = await createServer(':memory:')
    const health = await server.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(JSON.parse(health.payload)).toEqual({ status: 'ok' })

    const bad = await server.inject({ method: 'POST', url: '/api/telemetry/events', payload: { event_id: '' } })
    expect(bad.statusCode).toBe(400)

    const event = { event_id: 'event-1', junction_id: 'junction-a', vehicle_id: 'truck-1', vehicle_type: 'TRUCK', direction: 'NORTH', sequence_no: 1, timestamp: Date.now(), type: 'VEHICLE_ARRIVED' }
    const first = await server.inject({ method: 'POST', url: '/api/telemetry/events', payload: event })
    expect(first.statusCode).toBe(200)
    const duplicate = await server.inject({ method: 'POST', url: '/api/telemetry/events', payload: event })
    expect(JSON.parse(duplicate.payload).duplicate).toBe(true)

    const unknown = await server.inject({ method: 'GET', url: '/api/junctions/unknown' })
    expect(unknown.statusCode).toBe(404)
    await server.close()
  })

  it('serializes concurrent telemetry without losing vehicles or persisted versions', async () => {
    const server = await createServer(':memory:')
    const events = Array.from({ length: 50 }, (_, index) => server.inject({
      method: 'POST',
      url: '/api/telemetry/events',
      payload: {
        event_id: `concurrent-event-${index}`,
        junction_id: 'junction-a',
        vehicle_id: `vehicle-${index}`,
        vehicle_type: 'TRUCK',
        direction: index % 2 === 0 ? 'NORTH' : 'EAST',
        sequence_no: 1,
        timestamp: index,
        type: 'VEHICLE_ARRIVED',
      },
    }))
    const responses = await Promise.all(events)
    expect(responses.every((response) => response.statusCode === 200)).toBe(true)
    const response = await server.inject({ method: 'GET', url: '/api/junctions/junction-a' })
    const state = JSON.parse(response.payload) as { version: number; vehicles: Record<string, unknown>; queues: { NORTH: number; EAST: number } }
    expect(Object.keys(state.vehicles)).toHaveLength(50)
    expect(state.version).toBeGreaterThanOrEqual(50)
    expect(state.queues.NORTH).toBe(25)
    expect(state.queues.EAST).toBe(25)
    await server.close()
  })
})
