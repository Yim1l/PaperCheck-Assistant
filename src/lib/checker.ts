// 核心调度逻辑，不依赖 Vue。传入 reactive 对象即可驱动页面
import type { CheckFn } from './api'
import { createQueue } from './queue'
import type { Paragraph } from './types'

export interface State {
  paragraphs: Paragraph[]
  ruleIds: string[]
}

export function createChecker(state: State, check: CheckFn, limit = 3) {
  const queue = createQueue(limit)
  const controllers = new Map<number, AbortController>()
  let seq = 0
  const get = (id: number) => state.paragraphs.find((p) => p.id === id)

  // 让旧请求作废：换掉请求 ID 并中断
  function invalidate(p: Paragraph) {
    controllers.get(p.id)?.abort()
    controllers.delete(p.id)
    p.requestId = ++seq
    p.status = 'idle'
    p.error = ''
    p.issues = []
  }

  function load(source: string) {
    state.paragraphs.forEach(invalidate)
    state.paragraphs = source
      .split(/\n\s*\n/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text) => ({ id: ++seq, text, status: 'idle' as const, error: '', issues: [], requestId: 0 }))
  }

  function run(id: number, simulateFailure = false): Promise<void> {
    const target = get(id)
    if (!target || !state.ruleIds.length) return Promise.resolve()
    invalidate(target)
    const requestId = target.requestId
    const ruleIds = [...state.ruleIds]
    const controller = new AbortController()
    controllers.set(id, controller)
    target.status = 'queued'

    const current = () => {
      const p = get(id)
      return p && p.requestId === requestId ? p : undefined
    }

    return queue.add(async () => {
      const p = current()
      if (!p) return // 排队期间已作废
      p.status = 'checking'
      try {
        await check(p.text, ruleIds, controller.signal, (issue) => current()?.issues.push(issue), simulateFailure)
        const latest = current()
        if (latest) latest.status = 'done'
      } catch (e) {
        const latest = current()
        if (!latest) return
        latest.status = 'error'
        latest.error = e instanceof Error ? e.message : String(e)
      } finally {
        if (current()) controllers.delete(id)
      }
    })
  }

  const runAll = (failOne = false) => Promise.all(
    state.paragraphs.map((p, index) => run(p.id, failOne && index === Math.min(1, state.paragraphs.length - 1))),
  )

  function edit(id: number, text: string) {
    const p = get(id)
    if (!p) return
    invalidate(p)
    p.text = text
  }

  function accept(id: number, issueId: string) {
    const p = get(id)
    const issue = p?.issues.find((i) => i.id === issueId)
    // 检查完成前不允许改原文
    if (!p || !issue || p.status !== 'done' || issue.state || issue.start === null || issue.end === null) return
    const { start, end, suggestion } = issue
    const delta = suggestion.length - (end - start)
    p.text = p.text.slice(0, start) + suggestion + p.text.slice(end)
    issue.state = 'accepted'

    // 区间右端不包含在内，首尾相接的建议可以保留。
    for (const other of p.issues) {
      if (other.state || other.start === null || other.end === null || other.end <= start) continue
      if (other.start >= end) {
        other.start += delta
        other.end += delta
      } else {
        other.state = 'recheck'
      }
    }
  }

  function ignore(id: number, issueId: string) {
    const issue = get(id)?.issues.find((i) => i.id === issueId)
    if (issue && !issue.state) issue.state = 'ignored'
  }

  return {
    load, run, runAll, edit, accept, ignore,
    setLimit: queue.setLimit,
    stop() {
      for (const p of state.paragraphs) {
        if (p.status === 'queued' || p.status === 'checking') invalidate(p)
      }
    },
    rulesChanged: () => state.paragraphs.forEach(invalidate),
  }
}
