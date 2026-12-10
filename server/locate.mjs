// 把模型引用的原句定位回原文。宁可定位不到，也不猜
function normalize(s) {
  let out = ''
  const map = [] // 归一化后的第 n 个字符在原文中的下标
  for (let i = 0; i < s.length; i++) {
    if (/\s/.test(s[i])) continue
    out += s[i].replace(/[！-～]/, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace('。', '.')
    map.push(i)
  }
  return { out, map }
}

function find(text, quote) {
  const first = text.indexOf(quote)
  if (first < 0) return { index: -1, reason: '原文中找不到' }
  if (text.indexOf(quote, first + 1) >= 0) return { index: -1, reason: '原文中有多处匹配' }
  return { index: first }
}

export function locate(text, quote) {
  if (!quote?.trim()) return { stage: 'none', reason: '引用为空' }
  const exact = find(text, quote)
  if (exact.index >= 0) return { stage: 'exact', start: exact.index, end: exact.index + quote.length }
  const t = normalize(text)
  const q = normalize(quote).out
  const loose = find(t.out, q)
  if (loose.index < 0) return { stage: 'none', reason: loose.reason }
  return { stage: 'normalized', start: t.map[loose.index], end: t.map[loose.index + q.length - 1] + 1 }
}
