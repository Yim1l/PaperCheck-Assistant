import type { Mapping } from "@tiptap/pm/transform";
import type { Finding } from "./revisions";
export type Span = { from: number; to: number; adopted?: boolean };
export function remap(span: Span, mapping: Mapping): Span {
  let { from, to } = span;
  for (const step of mapping.maps) {
    // Boundary insertions belong outside a quote. An undo can reinsert a deleted quote.
    const collapsed = from === to;
    const left = step.map(from, collapsed ? -1 : 1);
    const right = step.map(to, collapsed ? 1 : -1);
    from = Math.min(left, right);
    to = Math.max(left, right);
  }
  return { from, to, adopted: span.adopted };
}
export function locate(
  span: Span,
  offsets: number[],
  lines: string[],
  text: string,
) {
  if (!text || span.to - span.from !== text.length) return;
  let lo = 0,
    hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= span.from) lo = mid + 1;
    else hi = mid;
  }
  if (lo && lines[lo - 1].startsWith(text, span.from - offsets[lo - 1]))
    return lo;
}
export function initialSpan(issue: Finding, offset: number): Span {
  return {
    from: offset + issue.start,
    to: offset + issue.start + issue.quote.length,
  };
}
