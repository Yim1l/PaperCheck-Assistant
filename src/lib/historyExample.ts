import type { Finding, Snapshot } from "./revisions";
export function historyExample() {
  const goal = "检查论文表述及实验结论。";
  const lines = [
    "摘要",
    "本文提出了一个很不错的调度算法。",
    "算法开销特别小。",
    "该方法效果很好。",
    "测试覆盖了多种环境。",
    "实验在室内与室外开展。",
    "任务完成速度比较快。",
  ];
  const issues: Finding[] = [
    ["很不错的", "基于剩余电量的", 2],
    ["特别小", "较低", 3],
    ["效果很好", "优于基线", 4],
    ["多种环境", "室内与室外两种环境", 5],
    ["比较快", "较快", 7],
  ].map(([q, r, n], k) => {
    const paragraph = Number(n),
      quote = String(q);
    return {
      paragraph,
      quote,
      replacement: String(r),
      kind: "语言",
      reason: "建议采用更明确的学术表述。",
      start: lines[paragraph - 1].indexOf(quote),
      evidence: k === 3 ? [6] : [],
      ignored: k === 1,
      wasAccepted: k === 2,
    };
  });
  const old: Snapshot = { lines, issues, goal, summary: "演示 · 首轮审校" };
  const current = [...lines];
  current[3] = "该方法优于基线。";
  current[5] = "实验仅在室内开展。";
  current[6] = "任务耗时见表 1。";
  return {
    lines: current,
    goal,
    rounds: [
      { lines: current, issues: [], goal, summary: "演示 · 第二轮审校" },
      old,
    ],
  };
}
