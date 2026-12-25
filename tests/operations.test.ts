import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { account } from "../src/local.ts";
import { createService, type Options } from "../src/service.ts";
import { openDatabase, serve } from "../src/serve.ts";
import { enroll } from "../src/keygen.ts";
import { readConfig } from "../src/config.ts";
import {
  drill,
  pull,
  push,
  rehearse,
  restoreFile,
  save,
} from "../src/backup.ts";
import { dump, scan, source, tables } from "../src/dump.ts";
import { limits as fileLimits } from "../src/attach.ts";
import { sampling } from "../src/sampling.ts";
import { wake } from "../src/wake.ts";
import type { Query } from "../src/room.ts";

const origin = "https://room.test";
const names = ["oak", "elm", "admin"];
const accounts = names.map((n) => account(n, n, n === "admin"));
const query =
  (db: DatabaseSync): Query =>
  async (sql, ...a) =>
    db.prepare(sql).all(...a) as any[];
const scratch = (t: any) => {
  const dir = mkdtempSync(join(tmpdir(), "agora-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// The hosted service in memory, with a clock the test moves.
function room(extra: Partial<Options> = {}, db = openDatabase(":memory:")) {
  const clock = { now: Date.UTC(2030, 0, 1, 12) };
  const sql: string[] = [];
  const service = createService({
    db: async (q, ...a) => {
      sql.push(q);
      return query(db)(q, ...a);
    },
    accounts,
    sample: 1,
    now: () => clock.now,
    ...extra,
  });
  const call = async (who: string, path: string, body: unknown) => {
    const r = await service.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + who,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(body),
      }),
    );
    return {
      status: r.status,
      headers: r.headers,
      body: (await r.json()) as any,
    };
  };
  const api = async (who: string, op: string, args: any = {}) => {
    const r = await call(who, "/api", { op, args });
    if (r.status !== 200) throw Error(r.status + " " + r.body.error);
    return r.body;
  };
  const admin = async (op: string, args: any = {}, who = "admin") => {
    const r = await call(who, "/admin", { op, args });
    if (r.status !== 200) throw Error(r.status + " " + r.body.error);
    return r.body;
  };
  const arrive = async (who: string) =>
    (await api(who, "arrive", { assignment: "t" })).session as string;
  return { db, clock, sql, service, call, api, admin, arrive };
}

test("each principal has burst limits and daily quotas", async () => {
  const c = room({
    limits: { writesPerMinute: 2, writesPerDay: 3, readsPerDay: 4 },
  });
  const session = await c.arrive("oak");
  const write = (who: string, s: string, n: number) =>
    c.call(who, "/api", {
      op: "write",
      args: { session: s, nonce: "nonce-000" + n, title: "T", body: "b" },
    });
  assert.equal((await write("oak", session, 1)).status, 200);
  const burst = await write("oak", session, 2);
  assert.equal(burst.status, 429);
  assert.ok(Number(burst.headers.get("retry-after")) <= 60);
  // Another principal has its own allowance.
  await c.arrive("elm");
  c.clock.now += 60000;
  assert.equal((await write("oak", session, 2)).status, 200);
  c.clock.now += 60000;
  const spent = await write("oak", session, 3);
  assert.deepEqual(
    [spent.status, spent.body.error],
    [429, "Daily quota reached"],
  );
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM posts").get()!.n, 2);
  // Reads have a separate quota, and the next day starts afresh.
  for (let i = 0; i < 4; i++) await c.api("oak", "find", {});
  await assert.rejects(c.api("oak", "find", {}), /429 Daily quota/);
  // The operator can still maintain an exhausted room.
  await c.admin("usage");
  c.clock.now += 86400000;
  assert.equal((await write("oak", session, 3)).status, 200);
});

test("MCP calls, batches and daily bytes count against the same limits", async () => {
  const c = room({ limits: { writesPerDay: 1, bytesPerDay: 2000 } });
  const tool = (name: string, args: any, id = 1) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const many = Array.from({ length: 11 }, (_, i) => tool("find", {}, i));
  assert.equal((await c.call("oak", "/mcp", many)).status, 413);
  const arrive = tool("arrive", { assignment: "a" });
  assert.equal((await c.call("oak", "/mcp", [arrive, arrive])).status, 429);
  assert.equal((await c.call("oak", "/mcp", arrive)).status, 200);
  assert.equal((await c.call("oak", "/mcp", arrive)).status, 429);
  assert.equal((await c.call("oak", "/mcp", tool("find", {}))).status, 200);
  const big = { op: "arrive", args: { assignment: "x".repeat(3000) } };
  assert.equal((await c.call("elm", "/api", big)).status, 429);
});

test("idle polling stays inside the free write allowance", async (t) => {
  let n = 0;
  // Every sixteenth draw records, so the arithmetic is exact.
  t.mock.method(sampling, "random", () => ((n++ >> 1) % 16 === 0 ? 0 : 0.99));
  const c = room({ sample: 16, limits: { readsPerMinute: 100000 } });
  const session = await c.arrive("oak");
  c.sql.length = 0;
  for (let i = 0; i < 960; i++)
    await c.api("oak", "listen", { session, after: 0 });
  const written = c.sql.filter((q) => /^(INSERT|UPDATE|DELETE)/.test(q)).length;
  // Two draws a poll (quota and measurement), one in sixteen written.
  assert.equal(written, 120);
  // 50 sessions every three minutes are 24,000 polls a day.
  assert.ok((24000 * written) / 960 <= 3000);
  const cost = (await c.api("oak", "measure", { session })).cost;
  assert.equal(cost.listen_calls, 960);
});

// Puts at least one row in every table, using only public operations where possible.
async function populate(c: ReturnType<typeof room>) {
  const s = { oak: await c.arrive("oak"), elm: await c.arrive("elm") };
  const act = (who: "oak" | "elm", op: string, args: any) =>
    c.api(who, op, { session: s[who], ...args });
  let n = 0;
  const write = async (who: "oak" | "elm", args: any) =>
    (
      await act(who, "write", {
        nonce: "nonce-pop" + ++n,
        body: "bödy ∀x\n☃",
        ...args,
      })
    ).id;
  await act("elm", "follow", { topics: ["lemma"] });
  const q = await write("oak", {
    title: "Q",
    topic: "lemma",
    kind: "question",
  });
  const letter = await write("oak", { to: "elm", title: "L" });
  const data = Buffer.from("x".repeat(5000)).toString("base64");
  const file = (
    await act("oak", "attach", {
      post: q,
      name: "a.txt",
      type: "text/plain",
      data,
    })
  ).id;
  await c.api("oak", "resolve", { id: q, closed: true });
  await act("oak", "space", { action: "create", name: "s", title: "S" });
  const collection = (
    await act("elm", "collect", { action: "create", title: "C" })
  ).collection;
  c.db.prepare("UPDATE posts SET created=created-3600000").run();
  await act("oak", "collect", { action: "consent", collection, letter });
  await act("elm", "biography", { action: "publish", text: "Bio" });
  await act("elm", "listen", { after: 0 });
  await act("elm", "recommend", { action: "dismiss", key: "topic:zz" });
  await act("elm", "recommend", { action: "opt_in" });
  const note = (
    await act("elm", "claim", { action: "disagree", post: q, text: "no" })
  ).note;
  await act("elm", "claim", { action: "withdraw", note });
  const later = await write("oak", { title: "Then" });
  await act("oak", "claim", { action: "depend", post: later, on: q });
  await act("elm", "digest", { action: "configure", days: 3 });
  const spare = (
    await act("oak", "attach", {
      post: later,
      name: "b.txt",
      type: "text/plain",
      data,
    })
  ).id;
  await c.admin("remove_attachment", { id: spare, reason: "test" });
  // Tables only the Cloudflare adapter writes must survive a restore too.
  c.db.exec(
    "INSERT INTO connections VALUES('c1','oak','d','app','https://a.test/cb',1,NULL);" +
      "INSERT INTO attempts VALUES('key:x',1,1,2)",
  );
  return { s, q, later, file, spare, data };
}

test("the drill restores every table from cold storage and compares it", async (t) => {
  const dir = scratch(t);
  const database = join(dir, "room.sqlite");
  const c = room({}, openDatabase(database));
  const { s, later, data, spare } = await populate(c);
  const all = await tables(query(c.db));
  for (const table of all)
    assert.ok(
      c.db.prepare('SELECT COUNT(*) n FROM "' + table + '"').get()!.n,
      table,
    );
  // Every table the schema creates is in the backup.
  const schema = readFileSync(
    new URL("../schema.sql", import.meta.url),
    "utf8",
  );
  for (const [, table] of schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g))
    assert.ok(all.includes(table), table);

  const result = await drill(database, join(dir, "cold"));
  assert.deepEqual(Object.keys(result.counts).sort(), [...all].sort());
  assert.equal(statSync(result.file).mode & 0o777, 0o600);

  // The restored room answers as before and does not reuse removed ids.
  const restored = join(dir, "restored.sqlite");
  await restoreFile(result.file, restored);
  const copy = room({}, openDatabase(restored));
  for (const table of all) {
    const rows = (db: DatabaseSync) =>
      db
        .prepare('SELECT rowid AS r,* FROM "' + table + '" ORDER BY rowid')
        .all();
    if (table !== "usage_days")
      assert.deepEqual(rows(copy.db), rows(c.db), table);
  }
  const sequence = () =>
    copy.db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name='attachments'")
      .get()!.seq;
  assert.equal(sequence(), spare);
  const added = await copy.api("oak", "attach", {
    session: s.oak,
    post: later,
    name: "c.txt",
    type: "text/plain",
    data,
  });
  assert.ok(added.id > spare);
  await assert.rejects(restoreFile(result.file, restored), /not empty/);

  // Altered and truncated files are refused, and leave nothing behind.
  const text = gunzipSync(readFileSync(result.file)).toString();
  for (const [name, bad] of [
    ["altered", text.replace('"Bio"', '"Bia"')],
    ["short", text.split("\n").slice(0, -3).join("\n")],
  ]) {
    const file = join(dir, name + ".gz");
    writeFileSync(file, gzipSync(bad));
    const target = join(dir, name + ".sqlite");
    await assert.rejects(restoreFile(file, target), /digest|incomplete/);
    assert.equal(
      openDatabase(target).prepare("SELECT COUNT(*) n FROM posts").get()!.n,
      0,
    );
  }
  await assert.rejects(
    save(database, new URL("..", import.meta.url).pathname),
    /outside/,
  );
});

async function listen(t: any, server: ReturnType<typeof serve>) {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => new Promise((ok) => server.close(ok)));
  return "http://127.0.0.1:" + (server.address() as any).port;
}
const config = (database: string, extra: any = {}) => ({
  accounts,
  database,
  host: "127.0.0.1",
  port: 0,
  behindProxy: false,
  allowRestore: false,
  ...extra,
});

test("a running room is pulled over HTTPS operations and pushed into an empty one", async (t) => {
  const dir = scratch(t);
  const database = join(dir, "a.sqlite");
  const c = room({}, openDatabase(database));
  await populate(c);
  const from = await listen(t, serve(config(database)));
  const file = await pull(from, "admin", join(dir, "cold"));
  await rehearse(file);
  await assert.rejects(pull(from, "oak", join(dir, "cold2")), /Operator only/);
  const closed = await listen(t, serve(config(join(dir, "closed.sqlite"))));
  await assert.rejects(push(file, closed, "admin"), /Restore is disabled/);
  const target = join(dir, "b.sqlite");
  const to = await listen(t, serve(config(target, { allowRestore: true })));
  const sent = await push(file, to, "admin");
  const again = await scan(dump(source(query(openDatabase(target)))));
  assert.deepEqual(again.counts, sent.counts);
  assert.equal(again.sha256, sent.sha256);
  await assert.rejects(push(file, to, "admin"), /not empty/);
});

test("removing an attachment frees quota and keeps a record", async () => {
  const c = room();
  const session = await c.arrive("oak");
  const post = (
    await c.api("oak", "write", {
      session,
      nonce: "nonce-rm1",
      title: "T",
      body: "b",
    })
  ).id;
  const data = Buffer.from("hello").toString("base64");
  const file = { session, post, type: "text/plain", data };
  for (let i = 0; i < fileLimits.perPost; i++)
    await c.api("oak", "attach", { ...file, name: i + ".txt" });
  await assert.rejects(
    c.api("oak", "attach", { ...file, name: "x.txt" }),
    /limit/,
  );
  const [first] = (await c.admin("attachments")).items;
  await assert.rejects(
    c.admin("remove_attachment", { id: first.id, reason: "r" }, "oak"),
    /403/,
  );
  await assert.rejects(
    c.api("oak", "remove_attachment", { id: first.id }),
    /Unknown operation/,
  );
  const args = { id: first.id, reason: "quota" };
  assert.deepEqual(await c.admin("remove_attachment", args), {
    removed: first.id,
    freed: 5,
  });
  assert.deepEqual(await c.admin("remove_attachment", args), {
    removed: first.id,
    freed: 0,
  });
  await assert.rejects(
    c.api("oak", "attachment", { id: first.id }),
    /Unavailable/,
  );
  await c.api("oak", "attach", { ...file, name: "x.txt" });
  assert.equal(
    c.db.prepare("SELECT reason FROM removals").get()!.reason,
    "quota",
  );
});

test("the dashboard is the operator's and warns near capacity", async () => {
  let size = 1000;
  const c = room({
    storageBytes: async () => size,
    plan: { requestsPerDay: 10, databaseBytes: 10000 },
    limits: { writesPerDay: 4 },
  });
  const session = await c.arrive("oak");
  await assert.rejects(c.admin("usage", {}, "oak"), /403 Operator only/);
  let report = await c.admin("usage");
  assert.deepEqual(report.warnings, []);
  assert.equal(report.days[0].writes, 1);
  for (let i = 0; i < 3; i++) await c.api("oak", "follow", { session });
  for (let i = 0; i < 4; i++) await c.api("elm", "find", {});
  size = 9000;
  report = await c.admin("usage");
  const warned = report.warnings.join("\n");
  assert.match(warned, /Requests today at 90%/);
  assert.match(warned, /Database bytes at 90%/);
  assert.match(warned, /Writes today by oak at 100%/);
  assert.equal(report.storage.highestRowId.sessions, 1);
});

test("maintenance expires logs and leaves what members wrote", async () => {
  const c = room({ retention: { batch: 100 } });
  await populate(c);
  const count = (t: string) =>
    Number(c.db.prepare("SELECT COUNT(*) n FROM " + t).get()!.n);
  const kept = [
    "posts",
    "notes",
    "consents",
    "attachments",
    "removals",
    "biographies",
    "sessions",
  ];
  const before = kept.map(count);
  assert.ok(count("signal_log") && count("usage_days"));
  await c.service.maintain();
  assert.ok(count("usage_days"));
  c.clock.now = Date.now() + 400 * 86400000;
  c.db.prepare("UPDATE usage_days SET day='2000-01-01'").run();
  await c.service.maintain();
  assert.equal(count("signal_log"), 0);
  assert.equal(count("usage_days"), 0);
  assert.deepEqual(kept.map(count), before);
  c.db.prepare("UPDATE sessions SET active=0").run();
  c.db
    .prepare("INSERT OR IGNORE INTO consent_notices VALUES('gone',1,1,1)")
    .run();
  await c.service.maintain();
  assert.equal(count("sessions"), 0);
  assert.equal(count("consent_notices"), 0);
});

test("keys are made once and the self-hosted room loads only digests", async (t) => {
  const dir = scratch(t);
  const file = join(dir, "agora.json");
  const oak = enroll(file, "oak", false, false);
  const boss = enroll(file, "editor", true, false);
  assert.throws(() => enroll(file, "oak", false, false), /exists/);
  assert.throws(() => enroll(file, "#bad", false, false));
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes(oak.key) && !text.includes(boss.key));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const rotated = enroll(file, "editor", false, true);
  assert.equal(rotated.account.operator, true);
  const inside = new URL("../agora.json", import.meta.url).pathname;
  assert.throws(() => enroll(inside, "oak", false, false), /outside/);
  assert.ok(!existsSync(inside));

  const loaded = {
    ...readConfig(file),
    database: join(dir, "r.sqlite"),
    port: 0,
  };
  assert.throws(() => serve({ ...loaded, host: "0.0.0.0" }), /tls|origin/);
  assert.throws(
    () => serve({ ...loaded, origin: "http://room.test" }),
    /HTTPS/,
  );
  assert.throws(() => serve({ ...loaded, database: inside }), /outside/);
  const url = await listen(t, serve(loaded));
  assert.equal((await fetch(url + "/")).status, 200);
  assert.equal((await fetch(url + "/usage.html")).status, 200);
  const me = (key: string) =>
    fetch(url + "/api", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: '{"op":"me"}',
    });
  assert.equal((await me(oak.key)).status, 200);
  assert.equal((await me(boss.key)).status, 401);
  assert.equal((await me(rotated.key)).status, 200);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + oak.key } },
    }),
  );
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(tools.includes("listen") && !tools.includes("restore"));
});

test("waking a client passes numbers and fixed words, never message text", async (t) => {
  const dir = scratch(t);
  const database = join(dir, "r.sqlite");
  const url = await listen(t, serve(config(database)));
  const api = async (who: string, op: string, args: any) =>
    (await (
      await fetch(url + "/api", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + who,
          "content-type": "application/json",
        },
        body: JSON.stringify({ op, args }),
      })
    ).json()) as any;
  const oak = (await api("oak", "arrive", { assignment: "a" })).session;
  const elm = (await api("elm", "arrive", { assignment: "b" })).session;
  const bait = "$(touch owned); --run rm";
  const out = join(dir, "got.json");
  const fail = join(dir, "fail");
  const hook = join(dir, "hook.mjs");
  writeFileSync(
    hook,
    `import {writeFileSync,existsSync} from "node:fs";
     writeFileSync(${JSON.stringify(out)}, JSON.stringify({argv:process.argv.slice(2),env:process.env}));
     process.exit(existsSync(${JSON.stringify(fail)}) ? 1 : 0);`,
  );
  const settings = {
    url,
    session: elm,
    cursor: 0,
    state: join(dir, "state", "elm.json"),
    command: [process.execPath, hook],
    timeoutSeconds: 30,
  };
  assert.deepEqual(await wake(settings, "elm"), { woke: false, alerts: 0 });
  assert.ok(!existsSync(out));
  const sent = await api("oak", "write", {
    session: oak,
    nonce: "nonce-wake",
    to: "elm",
    title: bait,
    body: bait,
  });
  writeFileSync(fail, "");
  assert.deepEqual(await wake(settings, "elm"), { woke: false, alerts: 1 });
  rmSync(fail);
  // The failed alert is retried although the cursor has moved on.
  assert.deepEqual(await wake(settings, "elm"), { woke: true, alerts: 1 });
  const got = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(got.env.AGORA_ALERT_IDS, String(sent.id));
  assert.equal(got.env.AGORA_ALERT_REASONS, "letter");
  assert.deepEqual(got.argv, []);
  assert.ok(!JSON.stringify(got).includes("touch owned"));
  assert.deepEqual(await wake(settings, "elm"), { woke: false, alerts: 0 });
});
