import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { preview } from "vite";
const base = "/PaperCheck-Assistant/";
const server = process.env.PUBLIC_URL
  ? null
  : await preview({
      base,
      preview: { host: "127.0.0.1", port: 5198, strictPort: true },
    });
const url = process.env.PUBLIC_URL || "http://127.0.0.1:5198" + base;
const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (!r.url().startsWith(url)) errors.push(r.url());
  });
  p.setDefaultTimeout(12000);
  await p.goto(url);
  await p.getByText(/浏览器模拟 · 不上传正文/).waitFor();
  const check = async () => {
    await p.locator("header .primary").click();
    await p.locator("header .primary:enabled").waitFor();
  };
  await check();
  assert.equal(await p.locator("aside .card").count(), 2);
  if (process.env.CAPTURE) await p.screenshot({ path: "docs/review.png" });
  await p.getByText("采纳", { exact: true }).first().click();
  await p.getByText("↶ 撤销").click();
  await p.goto(url + "?demo=1");
  await check();
  const para = p.locator(".tiptap p").nth(8);
  await para.click();
  await p.keyboard.press("End");
  for (let i = 0; i < 2; i++) await p.keyboard.press("ArrowLeft");
  for (let i = 0; i < 4; i++) await p.keyboard.press("Shift+ArrowLeft");
  await p.keyboard.insertText("84.0");
  await p.locator(".partial button:enabled").click();
  await p
    .getByText(/按正文计算相对提升 20%/)
    .first()
    .waitFor({ state: "attached" });
  await p.goto(url + "?demo=history");
  await p.locator(".history").nth(4).waitFor();
  if (process.env.CAPTURE) await p.screenshot({ path: "docs/history.png" });
  await p
    .locator(".history")
    .first()
    .getByText("采纳历史建议", { exact: true })
    .click();
  assert.match(await p.locator(".tiptap").textContent(), /基于剩余电量的/);
  assert.deepEqual(errors, []);
  console.log("Pages verified", url);
} finally {
  await browser.close();
  server?.httpServer.close();
}
