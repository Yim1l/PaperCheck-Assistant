import { readFile } from 'node:fs/promises'
import { createSSEParser } from '../server/sse.mjs'

const sample = process.argv[2]
if (!sample) throw new Error('用法：node test/probe-stream.mjs <脱敏段落文件>')
const text = (await readFile(sample, 'utf8')).trim()
if (!text) throw new Error('样本文字不能为空')
const origin = process.env.PAPER_PROBE_ORIGIN || 'http://127.0.0.1:3001'
const signal = AbortSignal.timeout(120_000)
const mode = await fetch(`${origin}/api/mode`, { signal })
if (!mode.ok || (await mode.json()).mock !== false) throw new Error('请先启动配置了密钥的真实模型后端')
const rules = await fetch(`${origin}/api/rules`, { signal })
if (!rules.ok) throw new Error(`读取规则失败：HTTP ${rules.status}`)
const ruleIds = (await rules.json()).map((rule) => rule.id)

const started = performance.now()
const response = await fetch(`${origin}/api/check`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text, ruleIds }),
  signal,
})
if (!response.ok || !response.body) throw new Error(`检查失败：HTTP ${response.status}`)

let issueCount = 0
let firstIssueMs = null
let doneMs = null
const feed = createSSEParser((data) => {
  const event = JSON.parse(data)
  const ms = Math.round(performance.now() - started)
  if (event.type === 'error') throw new Error(event.message)
  if (event.type === 'issue') {
    firstIssueMs ??= ms
    console.log(`+${ms}ms issue #${++issueCount} (${event.issue.stage})`)
  }
  if (event.type === 'done') doneMs = ms
})
for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) feed(chunk)
if (doneMs === null) throw new Error('连接提前结束')
console.log({ issueCount, firstIssueMs, doneMs, leadMs: firstIssueMs === null ? null : doneMs - firstIssueMs })
