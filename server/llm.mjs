import { createSSEParser } from './sse.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

export const mockMode = () => process.env.PAPER_MOCK === '1' || !process.env.DEEPSEEK_API_KEY

const tool = {
  type: 'function',
  function: {
    name: 'report_issue',
    description: '上报一个违反写作规则的问题。一个问题调用一次',
    parameters: {
      type: 'object',
      properties: {
        rule_id: { type: 'string' },
        quote: { type: 'string', description: '从原文逐字复制的片段，要足够长，保证在原文中只出现一次' },
        suggestion: { type: 'string', description: '用来直接替换 quote 的文字' },
        reason: { type: 'string' },
        retry_of: { type: 'string', description: '仅在重新上报定位失败的问题时填写' },
      },
      required: ['rule_id', 'quote', 'suggestion', 'reason'],
    },
  },
}

// 参数形成完整对象后可以先展示建议，整轮是否成功仍由结束事件决定。
export async function callModel({ messages, simulateFailure, signal, onCall }) {
  const key = process.env.DEEPSEEK_API_KEY
  if (mockMode()) return mockModel({ messages, simulateFailure, signal, onCall })

  const idle = new AbortController()
  let timer
  const reset = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new Error('模型响应超时')), 30000)
  }
  const calls = []
  const emitted = new Set()
  let finished = false
  const feed = createSSEParser((data) => {
    if (data === '[DONE]') return void (finished = true)
    const event = JSON.parse(data)
    if (event.error) throw new Error('模型流返回错误')
    const choice = event.choices?.[0]
    if (choice?.finish_reason === 'length') throw new Error('模型输出被截断')
    for (const part of choice?.delta?.tool_calls ?? []) {
      const call = (calls[part.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } })
      if (part.id) {
        if (call.id && call.id !== part.id) throw new Error('模型流中的工具调用 ID 不一致')
        call.id = part.id
      }
      if (part.function?.name) {
        if (part.function.name !== tool.function.name) throw new Error('模型返回了未知工具')
        call.function.name = part.function.name
      }
      if (part.function?.arguments) call.function.arguments += part.function.arguments
      if (!emitted.has(part.index) && call.id && call.function.name && isArgumentObject(call.function.arguments)) {
        emitted.add(part.index)
        onCall(call)
      }
    }
  })

  try {
    reset()
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.MODEL || 'deepseek-flash',
        messages,
        tools: [tool],
        stream: true,
        thinking: { type: 'disabled' },
      }),
      signal: AbortSignal.any([signal, idle.signal]),
    })
    if (!res.ok) throw new Error(`模型接口返回 ${res.status}：${(await res.text()).slice(0, 200)}`)
    const decoder = new TextDecoder()
    for await (const chunk of res.body) {
      reset()
      feed(decoder.decode(chunk, { stream: true }))
    }
    feed(decoder.decode())
    if (!finished) throw new Error('模型连接中断')
    const all = calls.filter(Boolean)
    if (emitted.size < all.length || all.some((call) => !isArgumentObject(call.function.arguments))) {
      throw new Error('模型返回的工具参数不完整或无效')
    }
    return all
  } finally {
    clearTimeout(timer)
  }
}

function isArgumentObject(s) {
  try {
    const value = JSON.parse(s)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  } catch {
    return false
  }
}

// 模拟模式：没有真正的 AI，只用来验证流程
async function mockModel({ messages, simulateFailure, signal, onCall }) {
  const text = messages[1].content.split('【待检查段落】\n')[1]
  const retrying = messages.length > 2
  const found = []
  const add = (rule_id, quote, suggestion, reason, retry_of) =>
    found.push({ rule_id, quote, suggestion, reason, retry_of })

  if (retrying) {
    const retry = messages.find((message) => message.role === 'tool' && message.content.includes('请重新调用'))
    if (retry && text.includes('效果很好')) {
      add('r2', '效果很好', '观察到性能变化', '缺少依据', retry.tool_call_id)
    }
  } else {
    if (text.includes('我们')) add('r3', '我们', '本文', '避免第一人称')
    if (text.includes('效果很好')) add('r2', '效果非常好', '观察到性能变化', '缺少依据') // 故意引错，触发重试
    if (text.includes('搞')) add('r1', '搞', '开展', '口语化')
    if (text.includes('显 著提升')) add('r2', '显著提升', '有所变化', '缺少显著性检验依据')
  }
  const calls = []
  for (const [i, args] of found.entries()) {
    await sleep(500, undefined, { signal })
    const call = { id: `call_${messages.length}_${i}`, type: 'function', function: { name: 'report_issue', arguments: JSON.stringify(args) } }
    calls.push(call)
    onCall(call)
  }
  await sleep(500, undefined, { signal })
  if (simulateFailure) throw new Error('模拟的模型故障，可重试本段')
  return calls
}
