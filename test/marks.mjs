import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/mode", (r) => r.fulfill({ json: { mock: true } }));
  await page.addInitScript(() => {
    const lines = ["室外有效", "其他段落", "室内样本", "独立批注"];
    const issues = [1, 4].map((n) => ({
      paragraph: n,
      quote: lines[n - 1],
      start: 0,
      evidence: n === 1 ? [3] : [],
      kind: "语言",
      reason: "验证",
      replacement: "",
    }));
    const goal = "复查";
    localStorage.setItem(
      "papercheck-v2",
      JSON.stringify({
        lines,
        goal,
        rounds: [{ lines, goal, issues, summary: "" }],
      }),
    );
  });
  await page.goto("http://127.0.0.1:5191");
  const flags = () => page.locator(".tiptap .flag").allTextContents();
  await page.locator(".flag").first().waitFor();
  await page.locator(".tiptap p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("。");
  assert.deepEqual(await flags(), ["室外有效", "独立批注"]);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await flags(), ["室外有效", "独立批注"]);
  await page.locator(".tiptap p").nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("变更");
  assert.deepEqual(await flags(), ["独立批注"]);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await flags(), ["室外有效", "独立批注"]);
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  assert.deepEqual(await flags(), ["室外有效", "独立批注"]);
  await page.keyboard.insertText("变更");
  assert.deepEqual(await flags(), ["独立批注"]);
  await page.keyboard.press("Control+z");
  const last = page.locator(".tiptap p").last();
  await last.click();
  await page.keyboard.press("Home");
  await page.keyboard.insertText("前缀");
  assert.ok((await flags()).includes("独立批注"));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("改");
  assert.ok(!(await flags()).includes("独立批注"));
  await page.keyboard.press("Backspace");
  assert.ok((await flags()).includes("独立批注"));
  await page.reload();
  await page
    .locator(".flag")
    .getByText("独立批注")
    .or(page.getByText("独立批注", { exact: true }))
    .first()
    .waitFor();
  assert.ok((await flags()).includes("独立批注"));
  assert.deepEqual(errors, []);
  console.log("Evidence invalidation, undo and paragraph moves passed");
} finally {
  await browser.close();
}
