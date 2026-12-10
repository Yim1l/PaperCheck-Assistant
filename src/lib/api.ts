import { createSSEParser } from './sse'
import type { Issue } from './types'

export type CheckFn = (
  text: string,
  ruleIds: string[],
  signal: AbortSignal,
  onIssue: (issue: Issue) => void,
  simulateFailure?: boolean,
) => Promise<void>

export function createCheckFn(url = '/api/check'): CheckFn {
  return async (text, ruleIds, signal, onIssue, simulateFailure) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ruleIds, simulateFailure }),
      signal,
    })
    if (!res.ok || !res.body) throw new Error(`请求失败（${res.status}）`)
    let finished = false
    const feed = createSSEParser((data) => {
      const event = JSON.parse(data)
      if (event.type === 'issue') onIssue(event.issue)
      if (event.type === 'error') throw new Error(event.message)
      if (event.type === 'done') finished = true
    })
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        feed(decoder.decode(value, { stream: true }))
      }
      feed(decoder.decode())
      if (!finished) throw new Error('连接中断，结果不完整')
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}
