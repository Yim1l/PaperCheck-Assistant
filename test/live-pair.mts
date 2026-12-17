import { planReview } from "../src/lib/revisions.ts";
import { mkdirSync,writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const lines = Array.from(
  { length: 20 },
  (_, i) =>
    "实验记录 " +
    (i + 1) +
    "：按固定种子生成网络，统计每轮调度的路径长度、充电等待时间及任务分配情况。",
);
lines[0] = "摘要：800节点时存活率相对提升18.6%。";
lines[4] = "对照组：2000节点时存活率相对提升18.6%。";
lines[10] = "实验：800节点时存活率由70%提升至83.02%。";
const next = [...lines];
next[10] = "实验：800节点时存活率由70%提升至80.5%。";
next[11] += "保留原始记录。";
const goal =
  "只核对摘要中800节点存活率的相对提升是否与实验数据一致，引用证据。";
const { ids } = planReview({ lines, goal, issues: [], summary: "" }, next);
const api = "http://127.0.0.1:18792/api/";
assert.equal((await (await fetch(api + "mode")).json()).mock, false);
mkdirSync("exports",{recursive:true});const results = [];
for (const partial of [false, true]) {
  const index = partial ? ids : next.map((_, i) => i + 1);
  const r = await fetch(api + "review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lines: index.map((n) => next[n - 1]),
      goal: (partial ? "仅检查所提供的片段，不推断全文。" : "") + goal,
    }),
  });
  assert.ok(r.ok);
  const events = (await r.text())
    .split("\n")
    .filter((s) => s.startsWith("data:"))
    .map((s) => JSON.parse(s.slice(5)));
  const issues = events.filter((e) => e.type === "issue").map((e) => e.issue);
  const row = {
    partial,
    index,
    totalTokens: events.reduce((a, e) => a + (e.tokens || 0), 0),
    rounds: events.filter((e) => e.type === "usage").length,
    done: events.at(-1).type === "done",
    hit: issues.some(
      (i) =>
        i.kind === "冲突" &&
        index[i.paragraph - 1] === 1 &&
        i.evidence.some((n) => index[n - 1] === 11),
    ),
    issues,
  };
  results.push(row);
  console.log(row);
  writeFileSync("exports/live-latest.json", JSON.stringify(results, null, 2));
  if (!row.done || row.totalTokens > 12000) break;
}
