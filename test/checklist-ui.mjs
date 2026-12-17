import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({ channel: "msedge" });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(4000);
  p.on("dialog", (d) => d.accept());
  await p.route("**/api/mode", (r) =>
    r.fulfill({ json: { mock: false, checklist: true } }),
  );
  await p.route("**/api/review", async (r) => {
    const { goal, revisit } = r.request().postDataJSON();
    assert.match(goal, /核验：实验条件/);
    const events = [
      {
        type: "check",
        check: {
          item: 1,
          label: "实验条件",
          kind: revisit?.length ? "待核对" : "一致",
          reason: "相同的节点规模",
          paragraph: 2,
          evidence: [9],
        },
      },
      { type: "done", summary: "已处理 1 项。" },
    ];
    await r.fulfill({
      contentType: "text/event-stream",
      body: events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
    });
  });
  await p.goto("http://127.0.0.1:5191");
  await p.getByText("添加核验项").click();
  assert.match(await p.locator("textarea").inputValue(), /核验：在 800/);
  await p.locator("textarea").fill("核验：实验条件");
  await p.locator("header .primary").click();
  await p.getByText("已处理 1 项。").waitFor();
  await p.locator(".checklist summary").click();
  await p.locator(".checklist button").last().click();
  await p.reload();
  await p.locator(".checklist").getByText("一致").waitFor();
  await p.locator(".tiptap p").nth(8).click();
  await p.keyboard.press("End");
  await p.keyboard.insertText("仅限室内");
  await p.locator(".impact").getByText("已修改").waitFor();
  await p.locator(".checklist summary").getByText("待复查").waitFor();
  const sent = p.waitForRequest((r) => r.url().endsWith("/api/review"));
  await p.locator("header .primary").click();
  assert.deepEqual((await sent).postDataJSON().revisit, [
    { item: 1, paragraphs: [2, 9], missing: false },
  ]);
  await p.getByText("一致 → 待核对", { exact: false }).waitFor();
  const local = await b.newPage();
  local.setDefaultTimeout(5000);
  local.on("dialog", (d) => d.accept());
  await local.route("**/api/mode", (r) =>
    r.fulfill({ json: { mock: false, checklist: true } }),
  );
  await local.route("**/api/review", (r) =>
    r.fulfill({
      contentType: "text/event-stream",
      body: 'data: {"type":"error","message":"offline"}\n\n',
    }),
  );
  await local.addInitScript(() => {
    const lines = Array.from({ length: 20 }, (_, i) => "内容" + i);
    lines[1] = "适用于室内外";
    lines[11] = "实验包括室内和室外";
    const goal = "核验：实验条件";
    const rounds = [
      {
        goal,
        lines,
        summary: "",
        issues: [],
        checks: [
          {
            item: 1,
            label: "实验条件",
            paragraph: 2,
            evidence: [12],
            kind: "一致",
          },
        ],
      },
    ];
    localStorage.setItem(
      "papercheck-v2",
      JSON.stringify({
        goal,
        rounds,
        lines: lines.map((s, i) => (i === 11 ? s + "（修订）" : s)),
      }),
    );
  });
  await local.goto("http://127.0.0.1:5191");
  const partial = local.waitForRequest((r) => r.url().endsWith("/api/review"));
  await local.getByRole("button", {name:"增量复查"}).click();
  const data = (await partial).postDataJSON();
  assert.equal(data.partial, true);
  assert.equal(data.lines.length, 20);
  assert.deepEqual(data.changed, [12]);
  assert.ok(data.candidates.length < 20 && data.candidates.includes(12));
  assert.deepEqual(
    data.revisit[0].paragraphs.map((n) => data.lines[n - 1]),
    ["适用于室内外", "实验包括室内和室外（修订）"],
  );
  console.log("Checklist UI and saved review passed");
} finally {
  await b.close();
}
