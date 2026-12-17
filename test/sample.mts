import { planReview } from "../src/lib/revisions.ts";
const lines = Array.from(
  { length: 30 },
  (_, i) =>
    "记录" +
    (i + 1) +
    "：各组使用相同的初始电量与伪随机种子，在相同硬件环境下运行，并分别保存日志文件以便复核。",
);
lines[0] = "摘要 A：800节点下存活率相对提升18.6%。";
lines[1] = "摘要 B：800节点下准确率提高5个百分点。";
lines[2] = "摘要 C：800节点下吞吐量相对提升10%。";
lines[3] = "摘要 D：800节点下能耗相对降低20%。";
lines[6] = "2000节点下存活率相对提升18.6%。";
lines[11] = "800节点下存活率由70%提升至83.02%。";
lines[16] = "800节点下准确率由80%提升至85%。";
lines[21] = "800节点下吞吐量由100提升至110请求/秒。";
lines[26] = "800节点下能耗由100降至80焦耳。";
const next = [...lines];
next[11] = lines[11].replace("83.02", "80.5");
next[21] = lines[21].replace("110", "120");
next[26] += "为平均值。";
const goal =
  "逐一核对摘要 A、B、C、D 的数值，仅在确有冲突时报告，引用摘要原句并关联相同条件的实验证据。";
const { ids } = planReview({ lines, goal, issues: [], summary: "" }, next);

export { lines, next, goal, ids };
