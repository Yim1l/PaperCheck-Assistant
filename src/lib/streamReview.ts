import { createSSEParser } from "./sse";
import type { Finding, Check } from "./revisions";
export type ReviewEvent =
  | { type: "queued"; ahead: number }
  | { type: "running" }
  | { type: "check"; check: Check }
  | { type: "issue"; issue: Finding }
  | {
      type: "step";
      name: string;
      args: Record<string, string | number> & { paragraph: number };
    }
  | { type: "usage"; tokens: number }
  | { type: "warning"; result: string }
  | { type: "error"; message: string }
  | { type: "done"; summary: string };
export async function streamReview(
  body: string,
  signal: AbortSignal,
  onEvent: (data: string) => void,
  reconnecting: () => void,
  context: unknown,
  resume?: string,
  taskKey = "activeReview",
) {
  const id = resume || crypto.randomUUID();
  const headers = { "X-Review-Id": id };
  let cursor = 0,
    terminal = false,
    legacy = false;
  const cancel = () => {
    if (!legacy)
      void fetch("/api/review", { method: "DELETE", headers }).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (let attempt = 0; attempt <= 3; attempt++) {
      signal.throwIfAborted();
      const reconnect = attempt > 0 || !!resume;
      if (attempt) {
        reconnecting();
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", wake);
            resolve();
          };
          const timer = setTimeout(wake, 400 * 2 ** attempt);
          signal.addEventListener("abort", wake, { once: true });
        });
        signal.throwIfAborted();
      }
      const res = await fetch("/api/review", {
        method: reconnect ? "GET" : "POST",
        headers: {
          ...headers,
          "Last-Event-ID": String(cursor),
          ...(!reconnect ? { "Content-Type": "application/json" } : {}),
        },
        body: reconnect ? undefined : body,
        signal,
      }).catch(() => null);
      signal.throwIfAborted();
      if (!res) continue;
      if (!res.ok || !res.body)
        throw Error(
          res.status === 404
            ? "任务不存在或已过期，请重新审校"
            : "请求失败 " + res.status,
        );
      legacy = !res.headers.has("x-review-id");
      if (!legacy)
        try {
          sessionStorage.setItem(
            taskKey,
            JSON.stringify({ id, context }),
          );
        } catch {
          onEvent(
            JSON.stringify({
              type: "warning",
              result: "本地空间不足，刷新后可能无法恢复任务",
            }),
          );
        }
      const feed = createSSEParser((data) => {
        if (terminal || signal.aborted) return;
        const e = JSON.parse(data);
        if (!legacy) {
          if (e.seq <= cursor) return;
          if (e.seq !== cursor + 1) throw Error("事件序号异常");
          cursor = e.seq;
        }
        terminal = e.type === "done" || e.type === "error";
        onEvent(data);
      });
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      try {
        while (!terminal) {
          const part = await reader.read().catch(() => null);
          if (!part || part.done) break;
          feed(part.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (terminal) return;
      if (legacy) break;
    }
    signal.throwIfAborted();
    throw Error("连接中断，未自动重复调用模型");
  } finally {
    signal.removeEventListener("abort", cancel);
    sessionStorage.removeItem(taskKey);
  }
}
