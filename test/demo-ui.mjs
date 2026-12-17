import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const b = await chromium.launch({channel:"msedge"});
try {
 const p = await b.newPage();
 p.setDefaultTimeout(4000);
 await p.goto("http://127.0.0.1:5191/?demo=1");
 const partial = p.getByRole("button",{name:"增量复查"});
 assert.ok(await partial.isDisabled());
 await p.locator("header .primary").click();
 await p.locator("header .primary:enabled").waitFor();
 await p.getByText("修改正文后可增量复查").waitFor();
 const para = p.locator(".tiptap p").nth(8);
 await para.click();
 await p.keyboard.press("End");
 await p.keyboard.press("ArrowLeft");
 await p.keyboard.press("ArrowLeft");
 for(let i=0;i<4;i++) await p.keyboard.press("Shift+ArrowLeft");
 await p.keyboard.insertText("84.0");
 await p.locator(".partial button:enabled").waitFor();
 console.log(await para.innerText(), await p.locator("#scope-hint").innerText());
 await partial.click();
 await p.locator("header .primary:enabled").waitFor();
 await p.getByText(/按正文计算相对提升 20%/).first().waitFor({state:"attached"});
 assert.equal(await p.evaluate(()=>localStorage.getItem("papercheck-v2")), null);
 console.log("Demo passed");
}finally{await b.close()}
