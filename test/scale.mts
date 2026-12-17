import { planReview } from "../src/lib/revisions.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
const live = process.argv.includes("--live"),
  results: any[] = [];
const api = "http://127.0.0.1:18792/api/";
const file = "exports/scale-" + Date.now() + ".json";
if (live) {
  mkdirSync("exports", { recursive: true });
  assert.equal((await (await fetch(api + "mode")).json()).mock, false);
}
for (const n of [30, 60, 120]) {
  const lines = Array.from(
    { length: n },
    (_, i) =>
      "数据集 D" +
      ([1, 1, 4, 2, 5, 3][Math.floor(i / 5)] ?? Math.floor(i / 5)) +
      " 的记录" +
      i +
      "：记录准确率测量时的运行环境，原始日志经匿名化处理并保留校验信息，供其他实验组复核。",
  );
  lines[0] = "摘要：数据集 D1 的准确率提高5个百分点。";
  lines[1] = "摘要：数据集 D2 的唯一基线为随机调度。";
  lines[2] = "结论：数据集 D3 的训练集与测试集不重叠。";
  lines[8] = "数据集 D1 的准确率由80%提升至85%。";
  lines[18] = "数据集 D2 的唯一基线为随机调度。";
  lines[28] = "数据集 D3 的训练集和测试集完全分离。";
  const next = [...lines];
  next[8] = lines[8].replace("85", "83");
  next[18] = lines[18].replace("随机", "距离优先");
  next[28] += "已复核。";
  for (let j = 3; j < n / 10; j++) next[j >= 8 ? j + 1 : j] += "版本更新。";
  const goal =
    "逐一核对摘要和结论的三项陈述，对照各自数据集的实验正文。只上报冲突并附对应证据，尽量并行读取。";
  const { ids } = planReview({ lines, issues: [], goal, summary: "" }, next);
  assert.equal(next.filter((s, i) => s !== lines[i]).length, n / 10);
  for (const id of [1, 2, 3, 9, 19, 29]) assert.ok(ids.includes(id));
  console.log(n, ids.length);
  if (!live) continue;
  for (const partial of [false, true]) {
    if (process.argv.includes("--last-only") && (n !== 120 || !partial))
      continue;
    if (results.reduce((s, r) => s + r.tokens, 0) >= 125000) process.exit(1);
    const idx = partial ? ids : next.map((_, i) => i + 1);
    const res = await fetch(api + "review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        goal: scopedGoal(goal, partial),
        lines: idx.map((i) => next[i - 1]),
      }),
    });
    assert.ok(res.ok);
    const events = (await res.text())
      .split("\n")
      .filter((s) => s.startsWith("data:"))
      .map((s) => JSON.parse(s.slice(5)));
    const issues = events
      .filter((e) => e.type === "issue")
      .map((e) => ({
        ...e.issue,
        paragraph: idx[e.issue.paragraph - 1],
        evidence: e.issue.evidence.map((i: number) => idx[i - 1]),
      }));
    const row = {
      n,
      partial,
      idx,
      issues,
      done: events.at(-1)?.type === "done",
      warnings: events.filter((e) => e.type === "warning"),
      terminal: events.at(-1),
      hits: [
        [1, 9],
        [2, 19],
      ].filter(([p, e]) =>
        issues.some(
          (i) =>
            i.kind === "冲突" && i.paragraph === p && i.evidence.includes(e),
        ),
      ).length,
      rounds: events.filter((e) => e.type === "usage").length,
      tokens: events.reduce((s, e) => s + (e.tokens || 0), 0),
    };
    results.push(row);
    writeFileSync(file, JSON.stringify(results, null, 2));
    console.log(row.hits, row.tokens, row.rounds, row.terminal);
    if (!row.done && row.terminal?.message?.includes("HTTP")) process.exit(1);
  }
}
export function scopedGoal(goal: string, partial: boolean) {
  return (
    (partial
      ? "仅核对片段，不得声称已查全文，证据不足标待核对。解释引用片段用[段8]格式。\n"
      : "") +
    "以目录方括号为段号。先按目标匹配对象、条件和具体断言，首轮并行read目标及最相关证据；跳过仅提及关键词的无关记录。优先批量提交独立判断，证据不足再补读。\n" +
    goal
  );
}
