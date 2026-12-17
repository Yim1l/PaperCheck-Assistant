import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { review } from "./reviewer.mjs";

export const schema = z
  .object({
    goal: z.string().trim().min(1).max(1500),
    lines: z.array(z.string().max(6000)).min(1).max(500),
    partial: z.boolean().optional(),
    candidates: z.array(z.number().int().positive()).min(1).max(500).optional(),
    changed: z.array(z.number().int().positive()).max(500).optional(),
    revisit: z
      .array(
        z.object({
          item: z.number().int().positive().max(8),
          paragraphs: z.array(z.number().int().positive()).max(500),
          missing: z.boolean(),
        }),
      )
      .max(8)
      .optional(),
  })
  .refine(
    ({ lines, revisit = [], goal, candidates, changed, partial }) =>
      (!candidates ||
        (partial &&
          candidates.every((n) => n <= lines.length) &&
          new Set(candidates).size === candidates.length)) &&
      (!changed ||
        (candidates &&
          changed.every(
            (n) => candidates.includes(n) && lines[n - 1]?.trim(),
          ))) &&
      new Set(revisit.map((r) => r.item)).size === revisit.length &&
      revisit.every(
        (r) =>
          r.item <=
            goal.split("\n").filter((s) => /^核验[：:]\s*\S/.test(s.trim()))
              .length && r.paragraphs.every((n) => n <= lines.length),
      ),
  );
export function taskHandler({
  mock,
  execute = review,
  store,
  limit = 3,
  capacity = 30,
  ttl = 600000,
}) {
  const jobs = new Map(),
    waiting = [];
  let active = 0;

  function save(job) {
    job.expires = Date.now() + (job.finished ? ttl : 3600000);
    store?.save(job);
  }
  function expire(job) {
    setTimeout(
      () => {
        jobs.delete(job.id);
        store?.prune();
      },
      Math.max(1, job.expires - Date.now()),
    ).unref();
  }
  function send(job, event, checkpoint) {
    if (job.finished) return;
    if (checkpoint) job.checkpoint = checkpoint;

    const frames = [];
    for (const item of Array.isArray(event) ? event : [event]) {
      const seq = job.events.length + 1;
      const frame =
        "id: " + seq + "\ndata: " + JSON.stringify({ ...item, seq }) + "\n\n";
      job.events.push(frame);
      frames.push(frame);
    }

    if (
      ["error", "done"].includes(
        (Array.isArray(event) ? event.at(-1) : event)?.type,
      )
    ) {
      job.finished = true;
      delete job.input;
      delete job.checkpoint;
    }
    save(job);
    for (const client of job.clients)
      for (const frame of frames) client.write(frame);
    if (job.finished) {
      for (const client of job.clients) client.end();
      job.clients.clear();
      expire(job);
    }
  }
  function drain() {
    while (active < limit && waiting.length) {
      const job = waiting.shift();
      if (job.finished) continue;
      active++;
      send(job, { type: "running" });
      const { lines, goal } = job.input;
      const batch = [];
      Promise.resolve()
        .then(() =>
          execute(
            lines,
            goal,
            (e) => (execute === review ? batch.push(e) : send(job, e)),
            job.ctrl.signal,
            mock,
            job.checkpoint,
            (cp) => send(job, batch.splice(0), cp),
            job.input,
          ),
        )
        .then(
          (summary) => send(job, [...batch, { type: "done", summary }]),
          (err) =>
            send(job, [...batch, { type: "error", message: err.message }]),
        )
        .finally(() => {
          active--;
          drain();
        });
    }
  }

  for (const row of store?.load() || []) {
    const job = { ...row, ctrl: new AbortController(), clients: new Set() };
    jobs.set(job.id, job);
    if (job.finished) expire(job);
    else if (job.checkpoint?.pending)
      send(job, {
        type: "error",
        message: "上次模型请求结果未知，已停止以避免重复计费",
      });
    else if (mock) waiting.push(job);
    else {
      job.paused = true;
      setTimeout(
        () => {
          if (job.paused) {
            jobs.delete(job.id);
            store.prune();
          }
        },
        Math.max(1, job.expires - Date.now()),
      ).unref();
    }
  }
  drain();
  return (req, res) => {
    const id = req.headers["x-review-id"] ?? randomUUID();
    if (!z.uuid().safeParse(id).success) return res.sendStatus(400);
    let job = jobs.get(id);
    if (req.method === "DELETE") {
      if (!job) return res.sendStatus(404);
      job.paused = false;
      job.ctrl.abort();
      delete job.input;
      send(job, { type: "error", message: "任务已取消" });
      return res.sendStatus(204);
    }
    const after = Number(req.headers["last-event-id"] ?? 0);
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after > (job?.events.length ?? 0)
    )
      return res.sendStatus(400);
    if (req.method === "POST" && req.is("application/json")) {
      const body = schema.safeParse(req.body);
      if (!body.success) return res.sendStatus(400);
      const digest = createHash("sha256")
        .update(JSON.stringify(body.data))
        .digest("hex");
      if (job && job.digest !== digest) return res.sendStatus(409);
      if (!job) {
        if (waiting.length + active >= capacity || jobs.size >= 300)
          return res.sendStatus(429);
        job = {
          id,
          digest,
          input: body.data,
          events: [],
          clients: new Set(),
          ctrl: new AbortController(),
        };
        jobs.set(id, job);
        waiting.push(job);
        send(job, { type: "queued", ahead: waiting.length - 1 });
        drain();
      }
    } else if (req.method !== "GET") return res.sendStatus(400);
    if (!job) return res.sendStatus(404);
    if (job.paused) {
      job.paused = false;
      waiting.push(job);
      drain();
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Review-Id": id,
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    for (const frame of job.events.slice(after)) res.write(frame);
    if (job.finished) return res.end();
    job.clients.add(res);
    res.on("close", () => job.clients.delete(res));
  };
}
