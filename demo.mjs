import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('./', import.meta.url))
const env = { ...process.env, PAPER_MOCK: '1', PORT: process.env.PAPER_API_PORT || '18791' }
const children = [
  spawn(process.execPath, ['server/workspace.mjs'], { cwd, env, stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5191', '--strictPort'],
    { cwd, env, stdio: 'inherit' }),
]

let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill()
}

for (const child of children) {
  child.on('exit', (code) => stop(code ?? 1))
  child.on('error', (error) => {
    console.error(error.message)
    stop(1)
  })
}
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
