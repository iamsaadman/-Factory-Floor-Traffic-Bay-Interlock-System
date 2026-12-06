import Fastify, { type FastifyReply } from 'fastify'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { createReadStream, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { openDatabase } from '../persistence/db.js'
import { JunctionRepo } from '../persistence/junctionRepo.js'
import { AuditRepo, type AuditFilters } from '../persistence/auditRepo.js'
import { createConfig } from '../domain/config.js'
import { createInitialState } from '../domain/engine.js'
import { SimulatedController } from '../controller/simulatedController.js'
import { TimerScheduler } from '../runtime/timerScheduler.js'
import { EffectExecutor } from '../runtime/effectExecutor.js'
import { ActorRegistry } from '../runtime/actorRegistry.js'
import { recoverAll } from '../runtime/recovery.js'
import type { Direction, VehicleType } from '../domain/types.js'

function envelope(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.code(status).send({ error: code, code, message, ...(details === undefined ? {} : { details }) })
}
const directionSchema = z.enum(['NORTH', 'SOUTH', 'EAST', 'WEST'])

export async function createServer(dbPath = process.env.DB_PATH ?? './data/interlock.db') {
  const server = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } })
  const allowedOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,https://iamsaadman.github.io')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  await server.register(cors, { origin: allowedOrigins })
  const db = openDatabase(dbPath)
  const controller = new SimulatedController()
  let registry: ActorRegistry
  const timers = new TimerScheduler(() => registry.actorMap())
  const executor = new EffectExecutor(controller, timers)
  registry = new ActorRegistry(db, executor)

  const junctionRepo = new JunctionRepo(db)
  const auditRepo = new AuditRepo(db)
  if (junctionRepo.list().length === 0) {
    const config = createConfig('junction-a')
    junctionRepo.create({ id: 'junction-a', name: 'Junction A', config, createdAt: Date.now() })
    junctionRepo.createInitialState(createInitialState(config, Date.now()), Date.now())
  }
  for (const record of junctionRepo.list()) registry.getOrCreate(record.id, record.name, record.config)
  await recoverAll(registry, timers)
  controller.registerCallback((junctionId, commandId, result) => {
    void registry.get(junctionId)?.enqueue({ type: 'CONTROLLER_ACK', commandId, result })
  })

  server.get('/api/health', async () => ({ status: 'ok' }))

  server.post('/api/junctions', async (request, reply) => {
    const bodySchema = z.object({
      id: z.string().min(1).optional(),
      name: z.string().min(1),
      timings: z.object({
        yellowMs: z.number().int().min(3000).optional(),
        allRedMs: z.number().int().min(1000).optional(),
        minimumGreenMs: z.number().int().min(1000).optional(),
        maximumGreenMs: z.number().int().min(5000).optional(),
        manualDefaultMs: z.number().int().optional(),
        manualMaximumMs: z.number().int().optional(),
        acknowledgementTimeoutMs: z.number().int().optional(),
      }).optional(),
    })
    const parsed = bodySchema.safeParse(request.body)
    if (!parsed.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed junction payload', parsed.error.flatten())
    const id = parsed.data.id ?? `junction-${cryptoRandom()}`
    if (junctionRepo.get(id)) return envelope(reply, 409, 'JUNCTION_EXISTS', 'Junction already exists')
    const config = createConfig(id, parsed.data.timings ?? {})
    registry.getOrCreate(id, parsed.data.name, config)
    return reply.code(201).send({ id, name: parsed.data.name, mode: registry.get(id)?.getState().mode, phase: registry.get(id)?.getState().phase })
  })

  server.get('/api/junctions', async () => junctionRepo.list().map((record) => {
    const state = registry.get(record.id)?.getState()
    return { id: record.id, name: record.name, mode: state?.mode ?? 'DEGRADED', phase: state?.phase ?? 'FAIL_SAFE_RED' }
  }))

  server.get('/api/junctions/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const state = registry.get(id)?.getState()
    if (!state) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    const queues = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 }
    for (const vehicle of Object.values(state.vehicles)) queues[vehicle.direction] += 1
    return { ...state, queues, serverTime: Date.now() }
  })

  server.post('/api/junctions/:id/commands', async (request, reply) => {
    const { id } = request.params as { id: string }
    const actor = registry.get(id)
    if (!actor) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    const schema = z.union([
      z.object({ type: z.literal('MANUAL_GREEN_REQUEST'), direction: directionSchema, duration: z.number().int().min(0).optional(), durationMs: z.number().int().min(0).optional() }),
      z.object({ type: z.literal('RETURN_TO_AUTOMATIC') }),
    ])
    const parsed = schema.safeParse(request.body)
    if (!parsed.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed command', parsed.error.flatten())
    const input = parsed.data.type === 'RETURN_TO_AUTOMATIC'
      ? { type: 'RETURN_TO_AUTOMATIC' as const }
      : { type: 'MANUAL_GREEN_REQUEST' as const, direction: parsed.data.direction, durationMs: parsed.data.durationMs ?? (parsed.data.duration === undefined ? 60000 : parsed.data.duration * 1000) }
    const result = await actor.enqueue(input)
    if (result.outcome.type === 'REJECTED') return envelope(reply, result.outcome.code === 'DEGRADED' ? 503 : 409, result.outcome.code, result.outcome.reason)
    return reply.send({ state: result.state, outcome: result.outcome })
  })

  server.post('/api/telemetry/events', async (request, reply) => {
    const schema = z.object({
      event_id: z.string().min(1), junction_id: z.string().min(1), vehicle_id: z.string().min(1),
      vehicle_type: z.enum(['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE']),
      direction: directionSchema, sequence_no: z.number().int().min(0), timestamp: z.number().int().nonnegative(),
      type: z.enum(['VEHICLE_ARRIVED', 'VEHICLE_CLEARED']).optional(),
    })
    const parsed = schema.safeParse(request.body)
    if (!parsed.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed telemetry payload', parsed.error.flatten())
    const event = parsed.data
    const actor = registry.get(event.junction_id)
    if (!actor) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    const base = {
      eventId: event.event_id, junctionId: event.junction_id, vehicleId: event.vehicle_id,
      vehicleType: event.vehicle_type as VehicleType, direction: event.direction as Direction,
      sequenceNo: event.sequence_no, timestamp: event.timestamp,
    }
    const input = event.type === 'VEHICLE_CLEARED'
      ? { type: 'VEHICLE_CLEARED' as const, ...base }
      : { type: 'VEHICLE_ARRIVED' as const, ...base }
    const result = await actor.enqueue(input)
    if (result.outcome.type === 'DUPLICATE') return reply.send({ duplicate: true, state: result.state })
    return reply.send({ duplicate: false, state: result.state, outcome: result.outcome })
  })

  server.post('/api/controller/ack', async (request, reply) => {
    const schema = z.object({ junctionId: z.string(), commandId: z.string(), result: z.enum(['ACK', 'NACK', 'OFFLINE']), delayMs: z.number().int().min(0).optional() })
    const parsed = schema.safeParse(request.body)
    if (!parsed.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed controller payload', parsed.error.flatten())
    const actor = registry.get(parsed.data.junctionId)
    if (!actor) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    if (parsed.data.delayMs) setTimeout(() => void actor.enqueue({ type: 'CONTROLLER_ACK', commandId: parsed.data.commandId, result: parsed.data.result }), parsed.data.delayMs)
    else await actor.enqueue({ type: 'CONTROLLER_ACK', commandId: parsed.data.commandId, result: parsed.data.result })
    return reply.send({ accepted: true })
  })

  server.post('/api/controller/behaviour', async (request, reply) => {
    const schema = z.object({ junctionId: z.string(), behaviour: z.enum(['NORMAL', 'MANUAL_MODE', 'OFFLINE', 'NACK_NEXT', 'DELAYED']), delayMs: z.number().int().min(0).optional() })
    const parsed = schema.safeParse(request.body)
    if (!parsed.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed behaviour payload', parsed.error.flatten())
    if (!registry.get(parsed.data.junctionId)) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    controller.setBehaviour(parsed.data.junctionId, parsed.data.behaviour, parsed.data.delayMs ?? 200)
    return reply.send({ accepted: true })
  })

  server.get('/api/junctions/:id/history', async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!registry.get(id)) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    const query = z.object({ eventType: z.string().optional(), direction: directionSchema.optional(), mode: z.enum(['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED']).optional(), from: z.coerce.number().optional(), to: z.coerce.number().optional(), limit: z.coerce.number().optional(), offset: z.coerce.number().optional() }).safeParse(request.query)
    if (!query.success) return envelope(reply, 400, 'VALIDATION_ERROR', 'Malformed history filters', query.error.flatten())
    const filters: AuditFilters = {}
    if (query.data.eventType !== undefined) filters.eventType = query.data.eventType
    if (query.data.direction !== undefined) filters.direction = query.data.direction
    if (query.data.mode !== undefined) filters.mode = query.data.mode
    if (query.data.from !== undefined) filters.from = query.data.from
    if (query.data.to !== undefined) filters.to = query.data.to
    if (query.data.limit !== undefined) filters.limit = query.data.limit
    if (query.data.offset !== undefined) filters.offset = query.data.offset
    return reply.send(auditRepo.query(id, filters))
  })

  server.get('/api/junctions/:id/stream', async (request, reply) => {
    const { id } = request.params as { id: string }
    const actor = registry.get(id)
    if (!actor) return envelope(reply, 404, 'NOT_FOUND', 'Junction not found')
    reply.raw.setHeader('Content-Type', 'text/event-stream')
    reply.raw.setHeader('Cache-Control', 'no-cache')
    reply.raw.setHeader('Connection', 'keep-alive')
    const snapshot = () => {
      const state = actor.getState()
      const queues = { NORTH: 0, SOUTH: 0, EAST: 0, WEST: 0 }
      for (const vehicle of Object.values(state.vehicles)) queues[vehicle.direction] += 1
      return { ...state, queues, serverTime: Date.now() }
    }
    const send = () => reply.raw.write(`data: ${JSON.stringify(snapshot())}\n\n`)
    send()
    const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15000)
    let previous = JSON.stringify(actor.getState())
    const poll = setInterval(() => {
      const current = JSON.stringify(actor.getState())
      if (current !== previous) { previous = current; send() }
    }, 100)
    reply.raw.on('close', () => { clearInterval(heartbeat); clearInterval(poll) })
  })

  const frontendRoot = resolve(process.cwd(), '../frontend/dist')
  if (existsSync(resolve(frontendRoot, 'index.html'))) {
    await server.register(fastifyStatic, { root: frontendRoot })
    server.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) return envelope(reply, 404, 'NOT_FOUND', 'API route not found')
      if (request.method === 'GET' && request.headers.accept?.includes('text/html')) {
        return reply.type('text/html').send(createReadStream(resolve(frontendRoot, 'index.html')))
      }
      return envelope(reply, 404, 'NOT_FOUND', 'Resource not found')
    })
  }

  server.addHook('onClose', async () => { timers.clearAll(); db.close() })
  return server
}
function cryptoRandom(): string { return Math.random().toString(36).slice(2, 10) }
