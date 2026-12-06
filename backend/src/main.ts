import { createServer } from './api/server.js'

const server = await createServer()
const port = Number(process.env.PORT ?? 3001)

await server.listen({ port, host: '0.0.0.0' })