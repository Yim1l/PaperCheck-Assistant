import { lines, next, goal, ids } from "./sample.mts";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const api = "http://127.0.0.1:18792/api/";
const expected = [1, 2, 3, 4, 7, 12, 17, 22, 27];
for (const n of expected) assert.ok(ids.includes(n), "遗漏段落 " + n);
if (!process.argv.includes("--live")) {
  console.log("离线选段通过", ids);
  process.exit(0);
}
assert.equal((await (await fetch(api + "mode")).json()).mock, false);
const resume = process.argv.includes("--partial-only");
const results = resume
  ? JSON.parse(readFileSync("exports/paired-current.json", "utf8"))
  : [];
if (resume) {
  assert.equal(results[0]?.partial, false);
  assert.ok(results[0].done);
  results.splice(1);
}
mkdirSync("exports", { recursive: true });
for (const partial of resume ? [true] : [false, true]) {
  const index = partial ? ids : next.map((_, i) => i + 1);
  const events = [];
  try {
    const r = await fetch(api + "review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: index.map((i) => next[i - 1]),
        goal: (partial ? "仅检查所提供的片段，不推断全文。" : "") + goal,
      }),
    });
    if (!r.ok) throw Error("HTTP " + r.status);
    for (const line of (await r.text()).split("\n"))
      if (line.startsWith("data:")) events.push(JSON.parse(line.slice(5)));
    if (!["done", "error"].includes(events.at(-1)?.type))
      throw Error("未收到结束事件");
  } catch (e) {
    events.push({ type: "error", message: String(e) });
  }
  const issues = events
    .filter((e) => e.type === "issue")
    .map(({ issue: i }) => ({
      ...i,
      paragraph: index[i.paragraph - 1],
      evidence: i.evidence.map((n) => index[n - 1]),
    }));
  const targets = new Map([
    [1, 12],
    [3, 22],
  ]);
  const hit = new Set(
    issues
      .filter(
        (i) =>
          i.kind === "冲突" && i.evidence.includes(targets.get(i.paragraph)),
      )
      .map((i) => i.paragraph),
  );
  const row = {
    partial,
    index,
    tp: hit.size,
    fp: issues.filter((i) => i.kind === "冲突").length - hit.size,
    uncertain: issues.filter((i) => i.kind === "待核对").length,
    terminal: events.at(-1),
    read: events
      .filter((e) => e.type === "step" && e.name === "read")
      .map((e) => index[e.args.paragraph - 1]),
    warnings: events.filter((e) => e.type === "warning"),
    fn: 2 - hit.size,
    total: events.reduce((s, e) => s + (e.tokens || 0), 0),
    rounds: events.filter((e) => e.type === "usage").length,
    done: events.at(-1).type === "done",
    issues,
  };
  results.push(row);
  console.log(row);
  writeFileSync(
    resume ? "exports/paired-current-recheck.json" : "exports/paired-current.json",
    JSON.stringify(results, null, 2),
  );
  if (!row.done || row.total > 12000) break;
}
