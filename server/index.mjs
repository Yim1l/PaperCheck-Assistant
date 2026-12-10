import http from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { checkParagraph } from './agent.mjs'
import { mockMode } from './llm.mjs'

try { process.loadEnvFile() } catch { /* 没有 .env 就用模拟模式 */ }
const PORT = Number(process.env.PORT || 3001)
const RULES = new URL(process.env.RULES_FILE || './rules.json', import.meta.url)

const readRules = async () => JSON.parse(await readFile(RULES, 'utf8'))
const saveRules = (rules) => writeFile(RULES, JSON.stringify(rules, null, 2))

async function readBody(req) {
  req.setEncoding('utf8')
  let raw = ''
  for await (const part of req) {
    raw += part
    if (raw.length > 50000) throw new Error('内容过长')
  }
  return JSON.parse(raw)
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function check(req, res) {
  const { text, ruleIds, simulateFailure } = await readBody(req)
  const rules = (await readRules()).filter((r) => Array.isArray(ruleIds) && ruleIds.includes(r.id))
  if (typeof text !== 'string' || !text.trim() || !rules.length) return json(res, 400, { message: '缺少段落或规则' })

  const abort = new AbortController()
  res.on('close', () => abort.abort()) // 前端取消时，一起停掉模型请求
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`)
  try {
    await checkParagraph({
      text, rules, simulateFailure: mockMode() && simulateFailure === true,
      signal: abort.signal, onIssue: (issue) => send({ type: 'issue', issue }),
    })
    send({ type: 'done' })
  } catch (e) {
    if (abort.signal.aborted) return
    console.error(e)
    send({ type: 'error', message: e.message })
  }
  res.end()
}

http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/mode') return json(res, 200, { mock: mockMode() })
    if (req.method === 'POST' && req.url === '/api/check') return await check(req, res)
    if (req.method === 'GET' && req.url === '/api/rules') return json(res, 200, await readRules())
    if (req.method === 'POST' && req.url === '/api/rules') {
      const { name, description } = await readBody(req)
      if (!name?.trim() || !description?.trim()) return json(res, 400, { message: '名称和说明不能为空' })
      const rule = { id: `r${Date.now()}`, name, description }
      await saveRules([...(await readRules()), rule])
      return json(res, 201, rule)
    }
    if (req.method === 'DELETE' && req.url.startsWith('/api/rules/')) {
      const id = req.url.slice('/api/rules/'.length)
      await saveRules((await readRules()).filter((r) => r.id !== id))
      return json(res, 200, {})
    }
    json(res, 404, { message: 'not found' })
  } catch (e) {
    console.error(e)
    if (!res.headersSent) json(res, 500, { message: e.message })
    else res.end()
  }
}).listen(PORT, '127.0.0.1', () => console.log(`server :${PORT} ${mockMode() ? '(模拟模式)' : '真实模型'}`))
