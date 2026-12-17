import { createServer } from "vite";
import { spawn } from "node:child_process";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
process.env.PORT = "19843";
const child = spawn(process.execPath, ["server/workspace.mjs"], {
  env: { ...process.env, PAPER_MOCK: "1" },
});
const server = await createServer({
  server: { port: 5183, host: "127.0.0.1", strictPort: true },
});
const browser = await chromium.launch({ channel: "msedge" });
try {
  await server.listen();
  const p = await browser.newPage();
  p.setDefaultTimeout(6000);
  for (let i = 0; i < 30; i++) {
    if (
      await fetch("http://127.0.0.1:19843/api/mode")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const methods = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/api/review")) methods.push(r.method());
  });
  await p.goto("http://127.0.0.1:5183");
  await p.locator("header .primary").click();
  await p.waitForFunction(() => !!sessionStorage.getItem("activeReview"));
  await p.reload();
  await p.locator("header .primary:enabled").waitFor();
  assert.deepEqual(methods, ["POST", "GET"]);
  assert.equal(await p.locator("aside .card").count(), 2);
  console.log("刷新恢复通过");
} finally {
  await browser.close();
  await server.close();
  child.kill();
}
