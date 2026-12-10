// 并发队列：任务的 Promise 结束（成功、失败、取消）后才释放名额
export function createQueue(limit = 3) {
  let active = 0
  const waiting: (() => void)[] = []

  const next = () => {
    while (active < limit && waiting.length) waiting.shift()!()
  }

  return {
    setLimit(n: number) {
      limit = n
      next()
    },
    add<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          active++
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              active--
              next()
            })
        })
        next()
      })
    },
  }
}
