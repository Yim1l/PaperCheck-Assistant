import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import mysql from "mysql2/promise";
import { setTimeout as wait } from "node:timers/promises";
import { Redis } from "ioredis";
import { once } from "node:events";
import { createServer } from "node:net";
const test = process.argv.includes("--test");
const dir = join(homedir(), ".papercheck", test ? "integration" : "stack");
mkdirSync(dir, { recursive: true });
const data = join(dir, "mysql"),
  secret = join(dir, "credentials"),
  init = join(dir, "init.sql");
const redis =
  process.env.REDIS_EXE ||
  join(
    homedir(),
    ".papercheck/tools/redis/Redis-8.12.2-Windows-x64-msys2/redis-server.exe",
  );
if (!existsSync(redis)) throw Error("请设置 REDIS_EXE 指向 redis-server.exe");
const port = test ? 33317 : 33316,
  rport = test ? 16381 : 16380;
for (const p of [port, rport]) {
  const srv = createServer().listen(p, "127.0.0.1");
  await once(srv, "listening");
  srv.close();
}
const base = ["--no-defaults", "--datadir=" + data];
if (!existsSync(secret)) {
  if (existsSync(data)) throw Error("目录已存在");
  const key = randomBytes(24).toString("hex");
  writeFileSync(secret, key, { flag: "wx", mode: 0o600 });
  writeFileSync(
    init,
    "ALTER USER 'root'@'localhost' IDENTIFIED BY '" +
      randomBytes(32).toString("hex") +
      "';\nCREATE DATABASE papercheck CHARACTER SET utf8mb4;\nCREATE USER 'paper'@'localhost' IDENTIFIED BY '" +
      key +
      "';\nGRANT ALL ON papercheck.* TO 'paper'@'localhost';\n",
  );
  const r = spawnSync(
    "mysqld",
    [...base, "--initialize-insecure", "--console"],
    { windowsHide: true, encoding: "utf8" },
  );
  if (r.status !== 0) throw Error(r.stderr);
}
const key = readFileSync(secret, "utf8");
const children = [];
function start(cmd, args, opts = {}) {
  const c = spawn(cmd, args, {
    windowsHide: true,
    stdio: ["ignore", "ignore", "inherit"],
    cwd: dir,
    ...opts,
  });
  children.push(c);
  return c;
}
const cleanup = () => {
  for (const c of [...children].reverse())
    if (c.exitCode === null && !c.signalCode && c.pid) {
      if (process.platform === "win32")
        spawnSync("taskkill", ["/PID", String(c.pid), "/F"], {
          windowsHide: true,
        });
      else c.kill();
    }
};
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));
start("mysqld", [
  "--no-defaults",
  "--no-monitor",
  ...base.slice(1),
  "--console",
  "--bind-address=127.0.0.1",
  "--mysqlx=OFF",
  "--port=" + port,
  ...(existsSync(init) && !existsSync(join(data, "papercheck"))
    ? ["--init-file=" + init]
    : []),
]);
start(redis, [
  "--bind",
  "127.0.0.1",
  "--port",
  String(rport),
  "--appendonly",
  "yes",
  "--requirepass",
  key,
]);
for (let i = 0; i < 50 && !existsSync(join(data, "public_key.pem")); i++)
  await wait(200);
const url =
  "mysql://paper:" +
  key +
  "@127.0.0.1:" +
  port +
  "/papercheck?serverPublicKey=" +
  encodeURIComponent(readFileSync(join(data, "public_key.pem"), "utf8"));
for (let i = 0; ; i++) {
  try {
    const c = await mysql.createConnection(url);
    await c.end();
    break;
  } catch (e) {
    if (i >= 50) throw Error(e.code);
    await wait(250);
  }
}
if (existsSync(init)) unlinkSync(init);
const redisUrl = "redis://:" + key + "@127.0.0.1:" + rport;
const client = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
console.log("Redis", await client.ping(), "MySQL ready");
client.disconnect();
const app = start(
  process.execPath,
  test ? ["--test", "test/restart.mjs"] : ["server/workspace.mjs"],
  {
    cwd: process.cwd(),
    stdio: "inherit",
    env: {
      ...process.env,
      PAPER_MYSQL: url,
      PAPER_REDIS: redisUrl,
      ...(test ? { PAPER_MOCK: "1" } : {}),
    },
  },
);
const [code] = await once(app, "exit");
process.exit(code ?? 1);
