import { build, preview } from "vite";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
const outDir = "exports/bench-" + Date.now();
await build({ logLevel: "error", build: { outDir } });
const browser = await chromium.launch({ channel: "msedge" });
const server = await preview({
  build: { outDir },
  preview: { host: "127.0.0.1", port: 5188, strictPort: true },
});
try {
  const rows = [];
  for (let run = 0; run < 3; run++) {
    const p = await browser.newPage();
    p.setDefaultTimeout(4000);
    p.on("pageerror", (e) => console.error(e.message));
    await p.route("**/api/mode", (r) => r.fulfill({ json: { mock: true } }));
    await p.addInitScript(() => {
      const lines = Array.from(
        { length: 500 },
        (_, i) => String(i).padStart(3, "0") + "甲乙丙丁" + "文".repeat(193),
      );
      const issues = lines.flatMap((s, i) =>
        [3, 5].map((start) => ({
          start,
          paragraph: i + 1,
          kind: "语言",
          evidence: [],
          quote: s.slice(start, start + 2),
          reason: "核对",
          replacement: "修订",
        })),
      );
      const goal = "检查";
      localStorage.setItem(
        "papercheck-v2",
        JSON.stringify({
          lines,
          goal,
          rounds: [{ lines, goal, summary: "测试", issues }],
        }),
      );
      for (const type of ["keydown", "paste", "click"])
        document.addEventListener(
          type,
          (e) => {
            if (type === "keydown" && e.key !== "a" && e.key !== "Backspace")
              return;
            const t = e.timeStamp;
            window.measure = {
              type,
              elapsed: new Promise((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve(performance.now() - t)),
                ),
              ),
            };
          },
          true,
        );
    });
    await p.goto("http://127.0.0.1:5188");
    await p.waitForSelector(".flag");
    assert.equal(await p.locator(".flag").count(), 1000);
    const para = p.locator(".tiptap p").nth([0, 250, 499][run]);
    await para.click();
    await p.keyboard.press("End");
    const key = (k) => p.keyboard.press(k);
    async function sample(action, type, i) {
      const ms = await p.evaluate((t) => {
        if (window.measure.type !== t) throw Error(window.measure.type);
        return window.measure.elapsed;
      }, type);
      if (i >= 5) rows.push({ run, action, ms });
    }
    for (const [action, k, n] of [
      ["input", "a", 245],
      ["delete", "Backspace", 200],
    ]) {
      for (let i = 0; i < 45; i++) {
        await key(k);
        await sample(action, "keydown", i);
      }
      assert.equal((await para.textContent()).length, n);
    }
    for (let i = 0; i < 45; i++) {
      await p.evaluate(() => {
        const d = new DataTransfer();
        d.setData("text/plain", "粘贴".repeat(50));
        document.activeElement.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: d,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await sample("paste", "paste", i);
    }
    assert.equal((await para.textContent()).length, 4700);
    for (let i = 0; i < 45; i++) {
      if (!i) {
        await p.reload();
        await p.waitForSelector(".flag");
        await p.getByText("待处理", { exact: true }).first().click();
      }
      if (!(await p.locator(".card button.primary:enabled").count()))
        throw Error(i + " " + (await p.locator(".card").first().textContent()));
      await p.locator(".card button.primary:enabled").first().click();
      await sample("accept", "click", i);
    }
    assert.equal(
      (await p.locator(".tiptap").textContent()).split("修订").length - 1,
      45,
    );
    await p.close();
    console.log("run", run);
  }
  writeFileSync(
    outDir + ".json",
    JSON.stringify({ version: browser.version(), rows }),
  );
  console.log(outDir);
  for (const a of new Set(rows.map((r) => r.action))) {
    const v = rows
      .filter((r) => r.action === a)
      .map((r) => r.ms)
      .sort((a, b) => a - b);
    console.log(
      a,
      v.length,
      ...[0.5, 0.95, 1].map((q) => v[Math.ceil(v.length * q) - 1]),
    );
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
