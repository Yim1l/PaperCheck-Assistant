import { build, preview } from "vite";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
const marks = process.argv.includes("--marks");
const compare = marks || process.argv.includes("--compare");
const results = [];
const root = "exports/editor-" + Date.now();
if (compare) {
  mkdirSync(root, { recursive: true });
  for (const size of [20, 1000]) {
    await build({
      logLevel: "error",
      build: { outDir: root + "/" + size },
      plugins: [
        {
          name: "compare-sidebar",
          enforce: "pre",
          transform(code, id) {
            if (!id.endsWith("/src/App.vue")) return;
            if (marks) {
              const call = "updateMarks(old, a, before);";
              assert.ok(code.includes(call));
              return code.replace(
                call,
                "const started=performance.now();" +
                  (size === 20 ? call : "touched.clear();refreshMarks();") +
                  "window.markTime=performance.now()-started;",
              );
            }
            assert.ok(code.includes("pageSize = 20;"));
            return code.replace("pageSize = 20;", "pageSize = " + size + ";");
          },
        },
      ],
    });
  }
}
const server = await preview({
  preview: { host: "127.0.0.1", port: 5187, strictPort: true },
});
const browser = await chromium.launch({ channel: "msedge" });
try {
  const lines = Array.from(
    { length: 500 },
    (_, i) => String(i).padStart(3, "0") + "甲乙丙丁" + "文".repeat(193),
  );
  const issues = lines.flatMap((_, i) =>
    [3, 5].map((start) => ({
      start,
      paragraph: i + 1,
      kind: "语言",
      evidence: [],
      quote: lines[i].slice(start, start + 2),
      reason: "核对",
      replacement: "",
    })),
  );
  for (const size of compare
    ? [1000, 20, 20, 1000, 20, 1000, 1000, 20]
    : [0, 1000]) {
    const count = compare ? 1000 : size;
    const page = await browser.newPage();
    await page.route("**/api/mode", (r) => r.fulfill({ json: { mock: true } }));
    await page.addInitScript(
      ({ lines, issues }) =>
        localStorage.setItem(
          "papercheck-v2",
          JSON.stringify({
            lines,
            goal: "检查",
            rounds: [{ lines, goal: "检查", summary: "测试", issues }],
          }),
        ),
      { lines, issues: issues.slice(0, count) },
    );
    if (compare)
      await page.route("http://127.0.0.1:5187/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/mode")
          return route.fulfill({ json: { mock: true } });
        if (path === "/" || /^\/assets\/[\w.-]+$/.test(path))
          return route.fulfill({
            path: root + "/" + size + (path === "/" ? "/index.html" : path),
          });
        return route.abort();
      });
    await page.addInitScript(() => {
      window.readyAt = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector(".tiptap p")) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() =>
            resolve({ ms: performance.now(), flags: document.querySelectorAll(".flag").length })
          ));
        });
        observer.observe(document, {childList:true, subtree:true});
      });
    });
    await page.goto("http://127.0.0.1:5187");
    const ready = await page.evaluate(() => window.readyAt);
    assert.equal(ready.flags, count);
    await page.locator(".tiptap p").last().click();
    await page.keyboard.press("End");
    assert.equal(await page.locator(".flag").count(), count);
    if (compare)
      assert.equal(
        await page.locator("aside .card").count(),
        marks ? 20 : size,
      );
    const times = [],
      updates = [];
    for (let i = 0; i < 36; i++) {
      await page.evaluate(() =>
        document.addEventListener(
          "beforeinput",
          () => {
            window.begin = performance.now();
          },
          { once: true },
        ),
      );
      await page.keyboard.press(i % 2 ? "Backspace" : "a");
      const ms = await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => r(performance.now() - window.begin)),
          ),
      );
      assert.ok(Number.isFinite(ms));
      if (i >= 6) times.push(ms);
      if (marks) {
        const elapsed = await page.evaluate(() => window.markTime);
        assert.ok(Number.isFinite(elapsed));
        assert.equal(
          await page.locator(".tiptap p").last().locator(".flag").count(),
          2,
        );
        if (i >= 6) updates.push(elapsed);
      }
    }
    assert.equal(await page.locator(".flag").count(), count);
    times.sort((a, b) => a - b);
    console.log({
      count,
      size: marks ? 20 : size,
      median: times[14],
      p95: times[28],
    });
    if (compare) {
      results.push({
        size,
        startup: ready.ms,
        times,
        updates,
        mode: marks ? (size === 20 ? "incremental" : "full") : "sidebar",
      });
      writeFileSync(root + "/results.json", JSON.stringify(results));
    }
    console.log(root, size, ready.ms);
    await page.close();
  }
  if (marks)
    for (const mode of ["full", "incremental"]) {
      for (const metric of ["updates", "times"]) {
        const a = results
          .filter((x) => x.mode === mode)
          .flatMap((x) => x[metric])
          .sort((a, b) => a - b);
        console.log(root, mode, metric, a.length, (a[59] + a[60]) / 2, a[113]);
      }
    }
} finally {
  await browser.close();
  server.httpServer.close();
}
