import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({ channel: "msedge" });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(3000);
  p.on("pageerror", console.error);
  await p.goto("http://127.0.0.1:5191");
  const click = (t) => p.getByText(t, { exact: ["正文","全文审校","增量复查"].includes(t) }).first().click();
  await click("全文审校");
  await p.locator(".card").nth(1).waitFor();
  await click("证据 ↗");
  await click("采纳");
  assert.match(await p.locator(".tiptap").innerText(), /优于基线/);
  await click("版本对照");
  await p.locator("article .add").first().waitFor();
  await click("正文");
  await click("撤销");
  assert.match(await p.locator(".tiptap").innerText(), /效果很好/);
  await p.reload();
  await p.locator(".card").nth(1).waitFor();
  await click("采纳");
  await click("全文审校");
  await p.getByText("再次检出 1").waitFor();
  await click("确认已解决");
  await p.reload();
  await click("复查清单");
  await p.getByText("已确认解决 1").waitFor();
  await click("撤销确认");
  await click("正文");
  const evidence = p.locator(".tiptap p").nth(8);
  await evidence.click();
  await p.keyboard.press("End");
  await p.keyboard.type("!");
  await p.getByText("关联证据已改或移除").waitFor();
  assert.equal(await p.locator(".flag").count(), 0);
  const upload = async (lines) =>
    p.locator("input[type=file]").setInputFiles({
      name: "v.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(lines.join("\n")),
    });
  const lines = Array.from({ length: 20 }, (_, k) => "段落" + k);
  lines[16] = "新方法效果很好。";
  await upload(lines);
  await click("全文审校");
  await p.locator("header .primary:enabled").waitFor();
  lines[9] = "新内容";
  await upload(lines);
  await p.getByText("初选 3/20 段",{exact:true}).waitFor();
  await click("增量复查");
  await p.getByText("沿用旧意见 1").waitFor();
  await upload(["甲乙丙丁"]);
  await p.getByText("复查范围覆盖全文，请全文审校").waitFor();
  assert.ok(await p.locator(".partial button").isDisabled());
  await p.route("**/api/review", (route) => {
    const events = [
      [0, "甲", "开头"],
      [2, "丙", "第三"],
      [0, "甲乙", "重叠"],
    ].map(([start, quote, replacement]) => ({
      type: "issue",
      issue: {
        paragraph: 1,
        kind: "语言",
        start,
        quote,
        replacement,
        evidence: [],
        reason: "测试",
      },
    }));
    events.push({ type: "done", summary: "完成" });
    return route.fulfill({
      contentType: "text/event-stream",
      body: events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
    });
  });
  await click("全文审校");
  await p.locator("header .primary:enabled").waitFor();
  await click("正文");
  const cards = p.locator("aside .card");
  const acceptAt = (k) => cards.nth(k).getByRole("button", { name: "采纳" });
  await acceptAt(0).click();
  assert.ok(await acceptAt(2).isDisabled());
  await acceptAt(1).click();
  await click("↶ 撤销");
  assert.equal(await p.locator(".tiptap").innerText(), "开头乙丙丁");
  await click("↷ 重做");
  assert.equal(await p.locator(".tiptap").innerText(), "开头乙第三丁");
  await click("已处理");
  assert.equal(await p.locator("aside .card:visible").count(), 2);
  const dl = p.waitForEvent("download");
  await click("导出正文");
  const { readFile } = await import("node:fs/promises");
  assert.equal(await readFile(await (await dl).path(), "utf8"), "开头乙第三丁");
  await p.reload();
  await p.getByText("语言 · 已采纳").nth(1).waitFor();
  await p.route("**/api/review", async route => {
    await new Promise(resolve => setTimeout(resolve, 500));
    await route.fulfill({status: 500});
  });
  await click("全文审校");
  await click("停止");
  await p.getByText("已停止，已恢复上轮结果").waitFor();
  await p.getByText("语言 · 已采纳").nth(1).waitFor();
  await click("全文审校");
  await p.getByText("未完成 ·").first().waitFor();
  await p.getByText("语言 · 已采纳").nth(1).waitFor();
  console.log("PASS");
} finally {
  await b.close();
}
