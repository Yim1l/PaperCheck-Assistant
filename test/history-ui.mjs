import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "msedge" });
try {
  const p = await browser.newPage();
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  let calls = 0;
  p.on("request", (r) => {
    if (r.url().endsWith("/api/review")) calls++;
  });
  await p.goto("http://127.0.0.1:5191/?demo=history");
  const row = (n) => p.locator(".history").nth(n);
  const adopt = (n) => row(n).getByText("采纳历史建议", { exact: true });
  const text = () => p.locator(".tiptap").textContent();
  await row(4).waitFor();
  assert.ok(await adopt(0).isEnabled());
  assert.equal(await adopt(1).count(), 0);
  assert.match(await row(2).innerText(), /上轮已采纳/);
  assert.ok(await adopt(3).isDisabled());
  assert.ok(await adopt(4).isDisabled());
  await adopt(0).click();
  assert.match(await text(), /基于剩余电量的/);
  assert.match(await row(0).innerText(), /已采纳历史建议/);
  await p.getByText("↶ 撤销").click();
  assert.match(await text(), /很不错的/);
  assert.ok(await adopt(0).isEnabled());
  await p.getByText("↷ 重做").click();
  assert.match(await text(), /基于剩余电量的/);
  await p.reload();
  await row(0)
    .getByText(/已采纳历史建议/)
    .waitFor();
  await row(1).getByText("恢复历史建议").click();
  await adopt(1).click();
  assert.match(await text(), /开销较低/);
  await p.getByText("重置演示").click();
  await row(1).getByText("恢复历史建议").waitFor();
  assert.equal(calls, 0);
  assert.deepEqual(errors, []);
  const live = await browser.newPage();
  live.setDefaultTimeout(4500);
  live.on("pageerror", (e) => errors.push(e.message));
  let round = 0;
  await live.route("**/api/review", async (route) => {
    const { lines } = route.request().postDataJSON();
    const findings = ["很不错", "开销", "稳定", "清晰"].map((quote, k) => ({
      type: "issue",
      issue: {
        paragraph: k + 1,
        quote,
        start: lines[k].indexOf(quote),
        replacement: ["有效", "代价", "可靠", "明确"][k],
        kind: "语言",
        reason: "改写",
        evidence: [],
      },
    }));
    const events = ++round === 1 ? findings : [findings[3]];
    events.push({ type: "done", summary: "完成" });
    await route.fulfill({
      contentType: "text/event-stream",
      body: events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
    });
  });
  await live.goto("http://127.0.0.1:5191/");
  await live
    .locator("input[type=file]")
    .setInputFiles({
      name: "sample.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("很不错。\n开销较低。\n结果稳定。\n表达清晰。"),
    });
  const full = live.locator("header .primary");
  await full.click();
  const cards = live.locator("aside .card");
  await cards.nth(3).getByText("忽略", { exact: true }).click();
  await cards.nth(1).getByText("忽略", { exact: true }).click();
  await cards.first().getByText("采纳", { exact: true }).click();
  await full.click();
  const old = live.locator(".history");
  await old
    .nth(3)
    .getByText(/已忽略，可在右侧恢复/)
    .waitFor();
  assert.match(await old.first().innerText(), /上轮已采纳/);
  assert.match(await old.nth(1).innerText(), /上轮已忽略/);
  await old.nth(2).getByText("采纳历史建议").click();
  assert.match(await live.locator(".tiptap").textContent(), /结果可靠/);
  assert.deepEqual(errors, []);
  console.log("History UI and two-round decisions passed");
} finally {
  await browser.close();
}
