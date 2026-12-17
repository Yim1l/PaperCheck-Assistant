import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function openStore(mock, port) {
  const dir = process.env.PAPER_STATE_DIR || join(homedir(), ".papercheck");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(
    join(dir, (mock ? "demo" : "live") + "-" + port + ".sqlite"),
  );
  db.exec(
    "PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,expires INTEGER,data TEXT)",
  );
  const save = db.prepare("INSERT OR REPLACE INTO tasks VALUES (?,?,?)");
  const remove = db.prepare("DELETE FROM tasks WHERE expires<=?");
  return {
    load() {
      remove.run(Date.now());
      return db
        .prepare("SELECT data FROM tasks ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(r.data));
    },
    save({ id, digest, input, events, checkpoint, finished, expires }) {
      save.run(
        id,
        expires,
        JSON.stringify({
          id,
          digest,
          input,
          events,
          checkpoint,
          finished,
          expires,
        }),
      );
    },
    prune() {
      remove.run(Date.now());
    },
  };
}
