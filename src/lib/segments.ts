import type { Issue } from './types'

// 把段落按区间切片，用于高亮。重叠时只高亮靠前的一处
export function toSegments(text: string, issues: Issue[]) {
  const ranges = issues
    .filter((i) => !i.state && i.start !== null && i.end !== null)
    .sort((a, b) => a.start! - b.start!)
  const segments: { text: string; issueId?: string }[] = []
  let pos = 0
  for (const r of ranges) {
    if (r.start! < pos) continue
    if (r.start! > pos) segments.push({ text: text.slice(pos, r.start!) })
    segments.push({ text: text.slice(r.start!, r.end!), issueId: r.id })
    pos = r.end!
  }
  if (pos < text.length) segments.push({ text: text.slice(pos) })
  return segments
}
