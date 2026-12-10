// 增量解析 SSE：网络分片和事件边界无关，所以要缓冲，凑齐一个完整事件才处理
export function createSSEParser(onData: (data: string) => void) {
  let buffer = ''
  return (chunk: string) => {
    buffer += chunk
    const events = buffer.split(/\r?\n\r?\n/) // 事件之间用空行分隔
    buffer = events.pop() ?? '' // 最后一段可能不完整，留到下次
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n')
      if (data) onData(data)
    }
  }
}
