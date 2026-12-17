import mysql from "mysql2/promise";
import { Queue, Worker } from "bullmq";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { review } from "./reviewer.mjs";
import { schema } from "./tasks.mjs";

export async function queueHandler(mock) {
  const db = mysql.createPool(process.env.PAPER_MYSQL);
  const mode = mock ? "demo" : "live";
  const name = "papercheck_" + mode;
  const config = new URL(process.env.PAPER_REDIS);
  const connection = {
    host: config.hostname,
    port: Number(config.port || 6379),
    password: decodeURIComponent(config.password) || undefined,
    maxRetriesPerRequest: 1,
  };
  await db.query(`CREATE TABLE IF NOT EXISTS ${name} (
 id char(36) PRIMARY KEY, digest char(64) NOT NULL, state varchar(16) NOT NULL,
 payload JSON, checkpoint JSON, events JSON NOT NULL, revision int NOT NULL DEFAULT 0,
 updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX status_time(state,updated)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const queue = new Queue(name, { connection });
  const running = new Map();
  const read = async (id) =>
    (await db.execute("SELECT * FROM " + name + " WHERE id=?", [id]))[0][0];
  const terminal = (r) => ["done", "error"].includes(r.state);
  // Commit events and checkpoint together. Reject late writes after cancellation or lease loss.
  async function commit(r, state, batch, cp = null) {
    const events = [
      ...r.events,
      ...batch.map((e, i) => ({ ...e, seq: r.events.length + i + 1 })),
    ];
    const payload = ["done", "error"].includes(state) ? null : r.payload;
    const [result] = await db.execute(
      "UPDATE " +
        name +
        " SET state=?,events=?,checkpoint=?,payload=?,revision=revision+1 WHERE id=? AND revision=?",
      [
        state,
        JSON.stringify(events),
        cp ? JSON.stringify(cp) : null,
        payload ? JSON.stringify(payload) : null,
        r.id,
        r.revision,
      ],
    );
    if (!result.affectedRows) throw Error("任务状态已改变");
    Object.assign(r, {
      state,
      events,
      checkpoint: cp,
      payload,
      revision: r.revision + 1,
    });
  }
  const enqueue = (id) =>
    queue.add(
      "review",
      { id },
      {
        jobId: id,
        attempts: 3,
        backoff: { type: "exponential", delay: 500 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  const worker = new Worker(
    name,
    async (job) => {
      const r = await read(job.id);
      if (!r || terminal(r)) return;
      if (r.checkpoint?.pending)
        return commit(r, "error", [
          {
            type: "error",
            message: "模型响应未知，停止自动重试以避免重复计费",
          },
        ]);
      const ctrl = new AbortController();
      running.set(r.id, ctrl);
      try {
        await commit(r, "running", [{ type: "running" }], r.checkpoint);
        const batch = [];
        const summary = await review(
          r.payload.lines,
          r.payload.goal,
          (e) => batch.push(e),
          ctrl.signal,
          mock,
          r.checkpoint ?? {},
          async (cp) => {
            ctrl.signal.throwIfAborted();
            await commit(r, "running", batch.splice(0), cp);
          },
          r.payload,
        );
        await commit(r, "done", [...batch, { type: "done", summary }]);
      } catch (e) {
        const current = await read(r.id);
        if (!current || terminal(current) || current.revision !== r.revision)
          return;
        if (e.message === "DeepSeek HTTP 429" && job.attemptsMade < 2) {
          await commit(
            r,
            "queued",
            [{ type: "warning", result: "限流，稍后重试" }],
            r.checkpoint?.resume ?? null,
          );
          throw e;
        }
        if (e.code && e.code.startsWith("E") && job.attemptsMade < 2) throw e;
        await commit(r, "error", [{ type: "error", message: e.message }]);
      } finally {
        running.delete(r.id);
      }
    },
    {
      connection: { ...connection, maxRetriesPerRequest: null },
      concurrency:
        mock && ["1", "2", "3", "5"].includes(process.env.PAPER_BENCH_WORKERS)
          ? Number(process.env.PAPER_BENCH_WORKERS)
          : 3,
      limiter: { max: 6, duration: 1000 },
      lockDuration: 10000,
      stalledInterval: 5000,
    },
  );
  for (const source of [queue, worker])
    source.on("error", (e) => console.error("队列异常", e.code ?? e.name));
  async function recover() {
    await db.query(
      "DELETE FROM " +
        name +
        " WHERE state IN ('done','error') AND updated < NOW()-INTERVAL 10 MINUTE",
    );
    const [rows] = await db.query(
      "SELECT id FROM " +
        name +
        " WHERE state IN ('queued','running') AND updated > NOW()-INTERVAL 1 HOUR",
    );
    for (const { id } of rows) if (!(await queue.getJob(id))) await enqueue(id);
  }
  await recover();
  const timer = setInterval(
    () => recover().catch(() => console.error("队列恢复失败")),
    30000,
  );
  timer.unref();
  return async (req, res) => {
    try {
      const id = req.headers["x-review-id"] ?? randomUUID();
      if (!z.uuid().safeParse(id).success) return res.sendStatus(400);
      let cursor = Number(req.headers["last-event-id"] ?? 0);
      if (!Number.isSafeInteger(cursor) || cursor < 0)
        return res.sendStatus(400);
      if (req.method === "POST") {
        const parsed = schema.safeParse(req.body);
        if (!parsed.success || !req.is("application/json"))
          return res.sendStatus(400);
        const payload = JSON.stringify(parsed.data);
        const digest = createHash("sha256").update(payload).digest("hex");
        await db.execute(
          "INSERT INTO " +
            name +
            " (id,digest,state,payload,events) VALUES (?,?,'queued',?,?) ON DUPLICATE KEY UPDATE id=id",
          [
            id,
            digest,
            payload,
            JSON.stringify([
              { type: "queued", seq: 1, ahead: await queue.getWaitingCount() },
            ]),
          ],
        );
        const row = await read(id);
        if (row.digest !== digest) return res.sendStatus(409);
        if (row.state === "queued") await enqueue(id);
      }
      let r = await read(id);
      if (!r) return res.sendStatus(404);
      if (req.method === "DELETE") {
        for (let i = 0; i < 5 && !terminal(r); i++) {
          try {
            await commit(r, "error", [
              { type: "error", message: "任务已取消" },
            ]);
            running.get(id)?.abort();
          } catch {
            r = await read(id);
          }
        }
        return res.sendStatus(terminal(r) ? 204 : 409);
      }
      if (!["GET", "POST"].includes(req.method) || cursor > r.events.length)
        return res.sendStatus(400);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Review-Id": id,
      });
      res.flushHeaders();
      while (!res.destroyed && r) {
        for (const e of r.events.slice(cursor)) {
          res.write("id: " + e.seq + "\ndata: " + JSON.stringify(e) + "\n\n");
          cursor = e.seq;
        }
        if (terminal(r)) break;
        await wait(150);
        r = await read(id);
      }
      res.end();
    } catch (e) {
      console.error("存储异常", e.code ?? e.name);
      if (!res.headersSent) res.sendStatus(503);
      else res.end();
    }
  };
}
