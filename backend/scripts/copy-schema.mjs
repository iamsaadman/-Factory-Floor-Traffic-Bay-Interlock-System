import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const source = resolve('src/persistence/schema.sql')
const destination = resolve('dist/persistence/schema.sql')

mkdirSync(dirname(destination), { recursive: true })
copyFileSync(source, destination)
