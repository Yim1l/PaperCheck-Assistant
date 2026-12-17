import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test(
  "模拟任务中途终止进程，恢复后每段只读一次，完成后再次重启可回放",
  { timeout: process.env.PAPER_QUEUE_BENCH ? 240000 : 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "papercheck-"));
    let child, url;
    async function start() {
      child = spawn(process.execPath, ["server/workspace.mjs"], {
        env: {
          ...process.env,
          PORT: "0",
          PAPER_STATE_DIR: dir,
          PAPER_MOCK: "1",
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      for await (const data of child.stdout) {
        const m = data.toString().match(/LISTEN (\d+)/);
        if (m) {
          url = "http://127.0.0.1:" + m[1] + "/api/review";
          break;
        }
      }
    }
    async function stop() {
      if (child.exitCode === null && !child.signalCode) {
        const closed = once(child, "exit");
        child.kill();
        await closed;
      }
    }
    t.after(async () => {
      await stop();
      await rm(dir, { recursive: true, force: true });
    });
    await start();
    const headers = {
      "X-Review-Id": crypto.randomUUID(),
      "Content-Type": "application/json",
    };
    const res = await fetch(url, {
      headers,
      method: "POST",
      body: JSON.stringify({
        goal: "检查",
        lines: ["效果很好", "存活率相对提升18.6%", "存活率由70%提升至80.5%"],
      }),
    });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let data = "";
    while (!data.includes('"name":"read"')) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      data += chunk.value;
    }
    await stop();
    await start();
    const get = async () => (await fetch(url, { headers })).text();
    const first = await get();
    const events = first
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(6)));
    assert.deepEqual(
      events
        .filter((e) => e.name === "read")
        .map((e) => e.args.paragraph)
        .sort(),
      [1, 2, 3],
    );
    assert.equal(events.filter((e) => e.type === "issue").length, 2);
    assert.equal(events.at(-1).type, "done");
    await stop();
    await start();
    assert.equal(await get(), first);
    if (process.env.PAPER_MYSQL) {
      const bench = process.env.PAPER_QUEUE_BENCH === "1";
      for (const concurrency of bench
        ? [1, 2, 3, 5, 5, 3, 2, 1, 2, 5, 1, 3]
        : [3]) {
        if (bench) {
          await stop();
          process.env.PAPER_BENCH_WORKERS = String(concurrency);
          await start();
        }
        const began = performance.now();
        const jobs = Array.from({ length: 30 }, () => crypto.randomUUID());
        const times = await Promise.all(
          jobs.map(async (id) => {
            const response = await fetch(url, {
              headers: { ...headers, "X-Review-Id": id },
              method: "POST",
              body: JSON.stringify({
                goal: "检查",
                lines: [
                  "效果很好",
                  "存活率相对提升18.6%",
                  "存活率由70%提升至80.5%",
                ],
              }),
            });
            const text = await response.text();
            assert.equal(text.match(/"type":"done"/g)?.length, 1);
            assert.equal(text.match(/"type":"issue"/g)?.length, 2);
            return performance.now() - began;
          }),
        );
        times.sort((a, b) => a - b);
        console.log({
          concurrency,
          jobs: times.length,
          p95: times[28],
          elapsed: times[29],
        });
      }
    }
  },
);
