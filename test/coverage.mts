import { planReview } from "../src/lib/revisions.ts";
import assert from "node:assert/strict";
import { execute } from "../server/reviewer.mjs";
import { readFileSync } from "node:fs";
const raw = JSON.parse(readFileSync("test/live-result.json", "utf8"));
const examples = [
  "存活率",
  "准确率",
  "吞吐量",
  "等待时间",
  "能耗",
  "延迟",
  "precision",
  "recall",
];
let hits = 0,
  total = 0,
  selected = 0,
  baseline = 0;
for (const term of examples)
  for (const offset of [3, 6, 9, 12, 15]) {
    const lines = Array.from(
      { length: 30 },
      (_, i) => "第" + i + "段实验记录。",
    );
    lines[0] = "摘要：方法性能有所改善。";
    lines[1] = "研究背景";
    lines[offset] = term + "在小规模场景提升15%。";
    lines[19] = "小规模实验的" + term + "提升15%。";
    lines[26] = "大规模场景的" + term + "提升18.6%。";
    const next = [...lines];
    next[19] = lines[19].replace("15", "18.6");
    const { ids } = planReview(
      { lines, goal: "核验", issues: [], summary: "" },
      next,
    );
    const required = [offset + 1, 20, 27];
    hits += required.filter((id) => ids.includes(id)).length;
    baseline += required.filter((id) => [1, 2, 19, 20, 21].includes(id)).length;
    total += required.length;
    selected += ids.length;
  }
console.log({ hits, total, baseline, selected, full: 1200 });
assert.equal(hits, total);
for (const r of raw) {
  const lines = r.index.map((n) =>
    n === 1
      ? "摘要：800节点时存活率相对提升18.6%。"
      : n === 11
        ? "实验：800节点时存活率由70%提升至80.5%。"
        : "其他段落",
  );
  const check = () =>
    execute("report", r.issues[0], lines, new Set(lines.map((_, i) => i + 1)));
  if (r.partial) assert.throws(check, /10.5个百分点/);
  else assert.equal(check().start, 0);
}
console.log("历史响应回放通过");
