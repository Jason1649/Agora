// Cold storage and the restore drill. Node only; the format is in dump.ts.
//   node src/backup.ts save DATABASE DIRECTORY     back up a local database
//   node src/backup.ts pull URL DIRECTORY          back up a running room (AGORA_KEY)
//   node src/backup.ts verify FILE                 check a stored backup
//   node src/backup.ts restore FILE DATABASE       restore into a new database
//   node src/backup.ts push FILE URL               restore into an empty room (AGORA_KEY)
//   node src/backup.ts drill DATABASE DIRECTORY    back up, restore and compare
//   node src/backup.ts rehearse FILE               restore a stored backup and compare
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";
import { createGunzip, createGzip } from "node:zlib";
import { outside } from "./config.ts";
import { dump, restore, scan, source, type Source } from "./dump.ts";
import { openDatabase } from "./serve.ts";
import type { Query, Row } from "./room.ts";

const query =
  (db: DatabaseSync): Query =>
  async (sql, ...a) =>
    db.prepare(sql).all(...a) as Row[];

export async function* lines(file: string) {
  const unzip = createGunzip();
  const input = createReadStream(file);
  input.on("error", (e) => unzip.destroy(e));
  yield* createInterface({ input: input.pipe(unzip), crlfDelay: Infinity });
}

// Written beside, then renamed, so a partial file is never taken for a backup.
export async function store(from: Source, directory: string, now = new Date()) {
  const dir = outside(directory, "Backups");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(
    dir,
    "agora-" + now.toISOString().replace(/[:.]/g, "-") + ".ndjson.gz",
  );
  if (existsSync(file)) throw Error("Backup already exists");
  async function* text() {
    for await (const line of dump(from)) yield line + "\n";
  }
  try {
    await pipeline(
      Readable.from(text()),
      createGzip(),
      createWriteStream(file + ".part", { mode: 0o600 }),
    );
    await scan(lines(file + ".part"));
    renameSync(file + ".part", file);
  } finally {
    rmSync(file + ".part", { force: true });
  }
  return file;
}

export async function save(database: string, directory: string) {
  const path = outside(database, "The database");
  if (!existsSync(path)) throw Error("No such database");
  const db = new DatabaseSync(path);
  try {
    // One read transaction gives a consistent snapshot while the room runs.
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    const file = await store(source(query(db)), directory);
    db.exec("COMMIT");
    return file;
  } finally {
    db.close();
  }
}

export async function restoreFile(file: string, database: string) {
  const path = outside(database, "The database");
  const db = openDatabase(path);
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = await restore(query(db), () => lines(file));
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

// Restores a stored backup into a scratch database, dumps that, and requires
// the same digest.
export async function rehearse(file: string) {
  const scratch = mkdtempSync(join(tmpdir(), "agora-drill-"));
  try {
    const target = join(scratch, "restored.sqlite");
    const stored = await restoreFile(file, target);
    const db = new DatabaseSync(target);
    try {
      const again = await scan(dump(source(query(db))));
      const [check] = db.prepare("PRAGMA integrity_check").all() as Row[];
      if (again.sha256 !== stored.sha256)
        throw Error("Restored data differs from the backup");
      if (check.integrity_check !== "ok")
        throw Error("Restored database is damaged");
      return { file, sha256: again.sha256, counts: again.counts };
    } finally {
      db.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const drill = async (database: string, directory: string) =>
  rehearse(await save(database, directory));

export function remote(url: string, key: string) {
  const target = new URL("/admin", url);
  if (
    target.protocol !== "https:" &&
    !["127.0.0.1", "[::1]"].includes(target.hostname)
  )
    throw Error("HTTPS required");
  return async (op: string, args: unknown = {}) => {
    const r = await fetch(target, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify({ op, args }),
      signal: AbortSignal.timeout(60000),
    });
    const body: any = await r.json();
    if (!r.ok) throw Error(body.error);
    return body;
  };
}

export const pull = (url: string, key: string, directory: string) => {
  const call = remote(url, key);
  return store(
    {
      tables: async () => (await call("tables")).tables,
      page: (table, after) => call("export", { table, after }),
    },
    directory,
  );
};

// The room must have restore mode on and nothing in it. Safe to run again after
// an interruption with `resume`, because rows replace themselves.
export async function push(
  file: string,
  url: string,
  key: string,
  resume = false,
) {
  const call = remote(url, key);
  const checked = await scan(lines(file));
  if (!resume) {
    const { tables } = await call("tables");
    for (const table of tables)
      if (
        (await call("export", { table })).rows.length &&
        table !== "usage_days"
      )
        throw Error("Target is not empty: " + table);
  }
  await scan(lines(file), async (table, row) => {
    await call("restore", { table, rows: [row] });
  });
  return checked;
}

if (import.meta.main) {
  const [command, a, b] = process.argv.slice(2);
  const key = () => {
    if (!process.env.AGORA_KEY)
      throw Error("Set AGORA_KEY to the operator key");
    return process.env.AGORA_KEY;
  };
  if (command === "save" && b) console.log(await save(a, b));
  else if (command === "pull" && b) console.log(await pull(a, key(), b));
  else if (command === "verify" && a)
    console.log((await scan(lines(a))).counts);
  else if (command === "restore" && b)
    console.log((await restoreFile(a, b)).counts);
  else if (command === "push" && b)
    console.log(
      (await push(a, b, key(), process.argv.includes("--resume"))).counts,
    );
  else if (command === "drill" && b) console.log(await drill(a, b));
  else if (command === "rehearse" && a) console.log(await rehearse(a));
  else
    throw Error(
      "Usage: backup save|pull|verify|restore|push|drill|rehearse (see src/backup.ts)",
    );
}
