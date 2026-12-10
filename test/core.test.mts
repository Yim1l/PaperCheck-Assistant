// 运行：先启动 npm run server（模拟模式），再执行 npx tsx test/core.test.mts
import assert from 'node:assert/strict'
import { createCheckFn, type CheckFn } from '../src/lib/api.ts'
import { createChecker, type State } from '../src/lib/checker.ts'
import type { Issue } from '../src/lib/types.ts'
import { toSegments } from '../src/lib/segments.ts'
import { locate } from '../server/locate.mjs'
import { callModel } from '../server/llm.mjs'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// 定位
assert.equal(locate('本文 提出方法', '本文提出方法').stage, 'normalized')
assert.equal(locate('好的，好的', '好的').stage, 'none')
assert.equal(locate('a  b', '  ').stage, 'none')
assert.equal(locate('中文，原文', '中文,原文').stage, 'normalized')
assert.equal(locate('中文原文', '中文，原文').stage, 'none')

// 并发上限、过期结果、取消后释放名额、单段失败
let active = 0, peak = 0
const fake: CheckFn = async (text, _r, signal, onIssue) => {
  peak = Math.max(peak, ++active)
  try {
    await sleep(30)
    // 故意不理会 signal 就回调，验证请求 ID 能拦住旧结果
    onIssue({ id: 'i1', ruleId: 'r1', quote: text[0], suggestion: 'X', reason: '', start: 0, end: 1, stage: 'exact' })
    signal.throwIfAborted()
    if (text.startsWith('坏')) throw new Error('boom')
  } finally { active-- }
}
const s: State = { paragraphs: [], ruleIds: ['r1'] }
const c = createChecker(s, fake)
c.load('一\n\n二\n\n三\n\n坏\n\n五\n\n六\n\n七')
const all = c.runAll()
await sleep(5)
c.edit(s.paragraphs[0].id, '新内容')
await all
assert.equal(peak, 3)
assert.equal(s.paragraphs[0].issues.length, 0)
assert.equal(s.paragraphs[0].status, 'idle')
assert.deepEqual(s.paragraphs.slice(1).map((p) => p.status), ['done', 'done', 'error', 'done', 'done', 'done'])
const first = c.run(s.paragraphs[1].id)
const second = c.run(s.paragraphs[1].id) // 重试覆盖旧请求
await Promise.all([first, second])
assert.equal(s.paragraphs[1].issues.length, 1)
const pending = c.runAll()
await sleep(5)
c.rulesChanged()
await pending
assert.ok(s.paragraphs.every((p) => p.status === 'idle' && !p.issues.length))

const completed = s.paragraphs[1]
await c.run(completed.id)
const stopping = c.run(s.paragraphs[2].id)
await sleep(5)
c.stop()
await stopping
assert.equal(completed.status, 'done')
assert.equal(completed.issues.length, 1)
assert.equal(s.paragraphs[2].status, 'idle')
assert.equal(s.paragraphs[2].issues.length, 0)

// 采纳后保留相邻区间，平移后方区间，只作废重叠项。
const p = s.paragraphs[2]
p.text = 'abcdef'; p.status = 'done'
const makeIssue = (id: string, start: number, end: number, suggestion: string): Issue =>
  ({ id, ruleId: 'r1', quote: p.text.slice(start, end), suggestion, reason: '', start, end, stage: 'exact' })
const before = makeIssue('before', 0, 1, 'A')
const accepted = makeIssue('accepted', 1, 2, 'XYZ')
const overlap = makeIssue('overlap', 1, 3, 'wrong')
const after = makeIssue('after', 2, 4, 'C')
const final = makeIssue('final', 4, 6, 'EF')
const unlocated: Issue = { ...makeIssue('unlocated', 0, 1, ''), start: null, end: null, stage: 'none' }
p.issues = [before, accepted, overlap, after, final, unlocated]
c.accept(p.id, accepted.id)
assert.equal(p.text, 'aXYZcdef')
assert.equal(accepted.state, 'accepted')
assert.deepEqual([before.start, before.end, before.state], [0, 1, undefined])
assert.deepEqual([after.start, after.end, after.state], [4, 6, undefined])
assert.equal(overlap.state, 'recheck')
assert.equal(unlocated.state, undefined)
assert.deepEqual(toSegments(p.text, p.issues).filter(x => x.issueId).map(x => x.text), ['a', 'cd', 'ef'])
c.accept(p.id, overlap.id)
assert.equal(p.text, 'aXYZcdef')
c.accept(p.id, after.id)
assert.equal(p.text, 'aXYZCef')
assert.deepEqual([final.start, final.end], [5, 7])
c.accept(p.id, final.id)
assert.equal(p.text, 'aXYZCEF')

// 连真实后端（模拟模式）：第一条应在整段完成前到达，定位失败后重试成功
const url = process.env.CHECK_URL || 'http://127.0.0.1:3001/api/check'
const check = createCheckFn(url)
const got: any[] = []
const t0 = Date.now()
await check('我们提出方法，效果很好。', ['r1', 'r2', 'r3'], new AbortController().signal, (i) => got.push({ ...i, at: Date.now() - t0 }))
const total = Date.now() - t0
assert.deepEqual(got.map((i) => i.stage), ['exact', 'retry'])
assert.ok(total - got[0].at > 500, '第一条应明显早于结束')
const demoText = '接下来搞了一组实验。'
await assert.rejects(check(demoText, ['r1'], new AbortController().signal, () => {}, true), /模拟的模型故障/)
const retried: string[] = []
await check(demoText, ['r1'], new AbortController().signal, (issue) => retried.push(issue.quote))
assert.deepEqual(retried, ['搞'])
const normalized: string[] = []
await check('实验结果显 著提升。', ['r2'], new AbortController().signal, (issue) => normalized.push(issue.stage))
assert.deepEqual(normalized, ['normalized'])

// Stub fetch in this process only. Repeated names must not corrupt the tool call.
const realFetch = globalThis.fetch
const previousKey = process.env.DEEPSEEK_API_KEY
const previousMock = process.env.PAPER_MOCK
const encoder = new TextEncoder()
let callsSeen = 0
function providerFrame(part: object) {
  return `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [part] } }] })}\n\n`
}
try {
  process.env.DEEPSEEK_API_KEY = 'test-placeholder'
  delete process.env.PAPER_MOCK
  globalThis.fetch = async () => new Response(new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(providerFrame({
        index: 0, id: 'tool-1', function: { name: 'report_issue', arguments: '{"quote":"' },
      })))
      controller.enqueue(encoder.encode(providerFrame({
        index: 0, function: { name: 'report_issue', arguments: '原文"}' },
      })))
      await sleep(30)
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }))
  const calls = await callModel({ messages: [], signal: new AbortController().signal, onCall: () => callsSeen++ })
  assert.equal(callsSeen, 1)
  assert.equal(calls[0].function.name, 'report_issue')
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { quote: '原文' })
} finally {
  globalThis.fetch = realFetch
  if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY
  else process.env.DEEPSEEK_API_KEY = previousKey
  if (previousMock === undefined) delete process.env.PAPER_MOCK
  else process.env.PAPER_MOCK = previousMock
}
console.log('ALL PASS')
