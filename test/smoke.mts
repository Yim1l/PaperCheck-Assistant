import assert from "node:assert/strict";
import { planReview } from "../src/lib/revisions.ts";
const api = "http://127.0.0.1:18792/api/";
if (!process.argv.includes("--live"))
  throw Error("此测试会消耗额度，需显式指定 --live");
assert.equal((await (await fetch(api + "mode")).json()).mock, false);
async function send(body) {
  const response = await fetch(api + "review", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Review-Id": crypto.randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  assert.ok(response.ok);
  const events = (await response.text())
    .split("\n")
    .filter((s) => s.startsWith("data:"))
    .map((s) => JSON.parse(s.slice(5)));
  console.log({
    summary: events.at(-1)?.summary,
    error: events.at(-1)?.message,
    rounds: events.filter((e) => e.type === "usage").length,
    tokens: events.reduce((a, e) => a + (e.tokens ?? 0), 0),
    verdicts: events.filter((e) => e.type === "check").map((e) => e.check.kind),
  });
  assert.equal(events.at(-1)?.type, "done");
  return events;
}
const polish = await send({
  lines: ["这个方法的效果真的特别好，在测试集上的准确率为93%。"],
  goal: "仅润色语言，保留事实和数值。",
});
assert.equal(polish.filter((e) => e.type === "usage").length, 1);
assert.ok(polish.some((e) => e.type === "issue" && e.issue.replacement));
const goal = "核验：摘要声称已完成室外验证，是否与实验记录一致？";
const lines = Array.from(
  { length: 12 },
  (_, i) => "记录" + i + "：材料已归档。",
);
lines[0] = "摘要：系统已在室内和室外完成验证。";
lines[8] = "实验记录：测试场景包含室内和室外，两类均完成实测。";
const first = await send({ goal, lines });
const check = first.find((e) => e.type === "check")?.check;
assert.equal(check?.kind, "一致");
const next = [...lines];
next[8] = "实验记录：测试场景仅包含室内，室外尚未开展实测。";
const { ids, impacts } = planReview(
  { goal, lines, issues: [], checks: [check], summary: "" },
  next,
);
assert.ok(ids.length < lines.length);
const events = await send({
  goal,
  partial: true,
  lines: next,
  candidates: ids,
  changed: [9],
  revisit: impacts.map((i) => ({
    item: i.item,
    paragraphs: i.links.map((l) => l.current!),
    missing: false,
  })),
});
const result = events.find((e) => e.type === "check").check;
assert.equal(result.kind, "冲突");
assert.deepEqual(
  new Set([result.paragraph, ...result.evidence]),
  new Set([1, 9]),
);
