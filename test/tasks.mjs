import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { taskHandler } from "../server/tasks.mjs";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
test("任务去重、冲突拒绝、排队取消及按序补发", async (t) => {
  let count = 0,
    peak = 0,
    active = 0;
  const execute = async () => {
    count++;
    peak = Math.max(peak, ++active);
    await wait(250);
    active--;
    return "完成";
  };
  const app = express();
  app.use(express.json(), taskHandler({ limit: 1, execute, mock: true }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  const request = (id, method = "POST", after = 0, goal = "检查") =>
    fetch("http://127.0.0.1:" + server.address().port, {
      method,
      headers: {
        "X-Review-Id": id,
        "Content-Type": "application/json",
        "Last-Event-ID": String(after),
      },
      body:
        method === "POST"
          ? JSON.stringify({ goal, lines: ["示例"] })
          : undefined,
    });
  const a = crypto.randomUUID(),
    b = crypto.randomUUID(),
    c = crypto.randomUUID();
  const first = await request(a);
  await first.body.cancel();
  const second = await request(b);
  const third = await request(c);
  const duplicate = await request(a);
  assert.equal((await request(a, "POST", 0, "不同")).status, 409);
  assert.equal((await request(b, "DELETE")).status, 204);
  assert.match(await second.text(), /已取消/);
  assert.match(await duplicate.text(), /done/);
  const replay = await (await request(a, "GET", 2)).text();
  assert.match(replay, /^id: 3/);
  assert.doesNotMatch(replay, /queued|running/);
  assert.match(await third.text(), /done/);
  assert.equal(count, 2);
  assert.equal(peak, 1);
});
