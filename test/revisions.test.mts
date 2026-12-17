import { test } from "node:test";
import assert from "node:assert/strict";
import { align, reconcile } from "../src/lib/revisions.ts";
const item = {
  paragraph: 1,
  start: 0,
  quote: "摘要",
  kind: "冲突",
  reason: "核验",
  replacement: "",
  evidence: [2],
};
const prev = {
  goal: "check",
  summary: "",
  lines: ["摘要", "正文"],
  issues: [item],
};
test("插入段落后证据和批注一起迁移", () => {
  const h = reconcile(prev, {
    ...prev,
    lines: ["标题", ...prev.lines],
    issues: [{ ...item, paragraph: 2, evidence: [3] }],
  }).history[0];
  assert.equal(h.target, 2);
  assert.equal(h.state, "再次检出");
  assert.equal(h.evidenceChanged, false);
});
test("证据改变且未复报需人工确认", () => {
  const h = reconcile(prev, { ...prev, lines: ["摘要", "新正文"], issues: [] })
    .history[0];
  assert.ok(h.evidenceChanged);
  assert.equal(h.state, "待确认");
});
test("重复段落不猜位置", () =>
  assert.equal(align(["重复", "重复"], ["重复"]).exact.size, 0));
test("目标改变后不自动继承", () =>
  assert.equal(
    reconcile(prev, { ...prev, goal: "new" }).history[0].state,
    "要求已变",
  ));
test("相似替换可对照，不可沿用区间", () => {
  const a = align(["相对提升18%"], ["相对提升15%"]);
  assert.equal(a.paired.get(1), 1);
  assert.equal(a.exact.size, 0);
});
import { planReview } from "../src/lib/revisions.ts";
test("局部复查传递证据失效，并标记沿用意见", () => {
  const lines = Array.from({ length: 20 }, (_, i) => "正文" + i);
  const r = planReview(
    {
      ...prev,
      lines,
      issues: [
        { ...item, evidence: [10] },
        { ...item, paragraph: 4, evidence: [1] },
        { ...item, paragraph: 17, evidence: [18] },
      ],
    },
    lines.map((s, i) => (i === 9 ? "更新" : s)),
  );
  assert.deepEqual(r.ids, [1, 4, 9, 10, 11]);
  assert.equal(r.retained[0].reused, true);
  assert.equal(r.retained.length, 1);
});
test("复查已选摘要也需未改过的准确率证据", () => {
  const lines = Array.from({ length: 30 }, (_, i) => "记录" + i);
  lines[0] = "摘要 A：存活率相对提升18.6%。";
  lines[1] = "摘要 B：准确率提高5个百分点。";
  lines[11] = "存活率由70%提升至83.02%。";
  lines[16] = "准确率由80%提升至85%。";
  const next = [...lines];
  next[11] = "存活率由70%提升至80.5%。";
  const { ids } = planReview({ ...prev, lines, issues: [] }, next);
  assert.ok(ids.includes(17) && ids.includes(12) && ids.length < 30);
});

import { restoreFinding } from "../src/lib/revisions.ts";
test("局部复审解释与证据同步映射，保留论文引用编号", () => {
  const issue = { ...item, reason: "[段2]参考文献[2]" };
  const restored = restoreFinding(issue, [3, 22]);
  assert.equal(restored.reason, "[段22]参考文献[2]");
  assert.equal(restored.paragraph, 3);
  assert.deepEqual(restored.evidence, [22]);
  assert.deepEqual(issue.evidence, [2]);
});

test("一致项没有批注，仍要在下轮携带原文和关联实验段", () => {
  const lines = [
    "方法见下文",
    "说明",
    "仅做室内实验",
    "环境",
    "房间内采集",
    "署名",
    "版本",
    "尾注",
  ];
  const result = planReview(
    {
      lines,
      goal: "核验：实验环境",
      summary: "",
      issues: [],
      checks: [
        {
          ...item,
          kind: "一致",
          item: 1,
          label: "实验环境",
          paragraph: 3,
          evidence: [5],
        },
      ],
    },
    [...lines.slice(0, -1), "新尾注"],
  );
  assert.ok(result.ids.includes(3) && result.ids.includes(5));
});

test("高频指标保留修改前后对象、未标对象及历史证据", () => {
  const lines = Array.from(
    { length: 30 },
    (_, i) => "数据集 D" + i + " 准确率记录" + i,
  );
  lines[1] = "数据集 D9 准确率变化";
  lines[4] = "数据集 A 准确率变化";
  lines[15] = "准确率变化";
  const next = [...lines];
  next[9] = "数据集 A 准确率修订";
  const { ids } = planReview(
    { ...prev, lines, issues: [{ ...item, paragraph: 10, evidence: [25] }] },
    next,
  );
  for (const n of [2, 5, 10, 16, 25]) assert.ok(ids.includes(n));
  assert.ok(!ids.includes(21));
});
test("实验条件收窄触发旧结论复查，删除证据退回全文", () => {
  const lines = [
    "适用于室内外",
    "背景",
    "方法",
    "采集场景包括室内和室外",
    "结果",
    "讨论",
    "附录",
  ];
  const snapshot = {
    ...prev,
    lines,
    issues: [],
    checks: [
      { ...item, item: 1, kind: "一致", label: "适用范围", evidence: [4] },
    ],
  };
  const next = [...lines];
  next[3] = "采集场景仅包括室内";
  const plan = planReview(snapshot, next);
  assert.deepEqual(
    plan.impacts[0].links.map((l) => l.current),
    [1, 4],
  );
  assert.ok(
    plan.ids.includes(1) && plan.ids.includes(4) && plan.ids.length < 7,
  );
  next[3] = "其他";
  assert.equal(planReview(snapshot, next).ids.length, 7);
  assert.equal(planReview(snapshot, ["新标题", ...lines]).impacts.length, 0);
});
