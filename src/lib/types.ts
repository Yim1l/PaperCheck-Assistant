export interface Rule { id: string; name: string; description: string }

export interface Issue {
  id: string
  ruleId: string
  quote: string
  suggestion: string
  reason: string
  note?: string
  start: number | null
  end: number | null
  stage: 'exact' | 'normalized' | 'retry' | 'none'
  state?: 'accepted' | 'ignored' | 'recheck'
}

export interface Paragraph {
  id: number
  text: string
  status: 'idle' | 'queued' | 'checking' | 'done' | 'error'
  error: string
  issues: Issue[]
  requestId: number // 只有 id 相同的请求才允许更新页面
}
