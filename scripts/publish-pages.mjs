import { copyFile, cp, mkdir, readdir, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = process.cwd()
const dist = resolve(root, 'frontend', 'dist')
const distAssets = resolve(dist, 'assets')
const siteAssets = resolve(root, 'assets')
const generatedAssetPattern = /^index-[A-Za-z0-9_-]+\.(?:js|css)$/

await mkdir(siteAssets, { recursive: true })
for (const entry of await readdir(siteAssets, { withFileTypes: true })) {
  if (entry.isFile() && generatedAssetPattern.test(entry.name)) {
    await unlink(resolve(siteAssets, entry.name))
  }
}

for (const entry of await readdir(distAssets, { withFileTypes: true })) {
  const source = resolve(distAssets, entry.name)
  const destination = resolve(siteAssets, entry.name)
  if (entry.isDirectory()) await cp(source, destination, { recursive: true, force: true })
  else await copyFile(source, destination)
}

for (const entry of await readdir(dist, { withFileTypes: true })) {
  if (entry.isFile() && entry.name !== 'index.html') {
    await copyFile(resolve(dist, entry.name), resolve(root, entry.name))
  }
}
await copyFile(resolve(dist, 'index.html'), resolve(root, 'index.html'))
