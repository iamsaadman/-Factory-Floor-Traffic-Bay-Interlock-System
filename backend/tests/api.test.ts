import { describe, expect, it, afterEach } from 'vitest'
import { createServer } from '../src/api/server.js'

describe('REST API', () => {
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
})
