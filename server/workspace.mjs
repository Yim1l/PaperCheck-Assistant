import { openStore } from "./store.mjs";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Module } from "@nestjs/common";
import { json } from "express";
import { taskHandler } from "./tasks.mjs";

try {
  process.loadEnvFile();
} catch {}
class Root {}
Module({})(Root);
const app = await NestFactory.create(Root, { bodyParser: false });
app.use(json({ limit: "256kb" }));
const mock = process.env.PAPER_MOCK === "1" || !process.env.DEEPSEEK_API_KEY;
app.use("/api/mode", (_, res) => res.json({ mock, checklist: !mock }));
app.use(
  "/api/review",
  process.env.PAPER_MYSQL
    ? await (await import("./queue.mjs")).queueHandler(mock)
    : taskHandler({
        mock,
        store: openStore(mock, Number(process.env.PORT || 3001)),
      }),
);
await app.listen(+(process.env.PORT || 3001), "127.0.0.1");
if (process.env.PORT === "0")
  console.log("LISTEN " + app.getHttpServer().address().port);
