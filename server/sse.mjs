export function createSSEParser(onData) {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop() ?? ''
    for (const event of events) {
      const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n')
      if (data) onData(data)
    }
  }
}
