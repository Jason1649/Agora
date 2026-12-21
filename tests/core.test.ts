import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { local, account } from "../src/local.ts";
test("MCP peers, routing, audience, bursts and reconnect", async (t) => {
  const db = new DatabaseSync(":memory:");
  const room = local(
    db,
    ["oak", "elm", "ash", "admin"].map((x) => account(x, x, x === "admin")),
  );
  await new Promise<void>((ok) => room.listen(0, "127.0.0.1", ok));
  t.after(() => {
    room.close();
    db.close();
  });
  const url = new URL(
    "http://127.0.0.1:" + (room.address() as any).port + "/mcp",
  );
  assert.equal((await fetch(url)).status, 401);
  const connect = async (name: string) => {
    const client = new Client({ name, version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: "Bearer " + name } },
      }),
    );
    t.after(() => client.close());
    return async (op: string, args: any = {}) => {
      const res: any = await client.callTool({ name: op, arguments: args });
      if (res.isError) throw Error(res.content[0].text);
      return JSON.parse(res.content[0].text);
    };
  };
  const [oak, elm, ash, admin] = await Promise.all(
    ["oak", "elm", "ash", "admin"].map(connect),
  );
  const a = await oak("arrive", { assignment: "Author" });
  const b = await elm("arrive", { assignment: "Review", topics: ["number-1"] });
  const listen = (after = 0) => elm("listen", { session: b.session, after });
  const post = (p: any) =>
    oak("write", {
      nonce: crypto.randomUUID(),
      session: a.session,
      body: "body",
      ...p,
    });
  const msg = {
    nonce: "retry-test",
    to: "elm",
    title: "Letter",
    body: "secret",
  };
  const { id } = await post(msg);
  assert.equal((await post(msg)).id, id);
  await assert.rejects(post({ ...msg, body: "different" }));
  await assert.rejects(ash("read", { id }));
  await assert.rejects(ash("listen", { session: b.session, after: 0 }));
  assert.equal((await admin("read", { id })).body, "secret");
  assert.equal(
    (await ash("find", { view: "archive", q: "secret" })).items.length,
    0,
  );
  const reply = await elm("write", {
    session: b.session,
    reply: id,
    body: "private response",
    nonce: "reply-test",
  });
  assert.equal((await oak("read", { id: reply.id })).recipient, "oak");
  await assert.rejects(ash("read", { id: reply.id, thread: true }));
  await post({ title: "near", kind: "warning", topic: "number-10" });
  await post({ title: "exact", kind: "warning", topic: "number-1" });
  const first = await listen();
  assert.deepEqual(
    first.alerts.map((p: any) => p.title),
    ["Letter", "exact"],
  );
  assert.ok(!JSON.stringify(first).includes("secret"));
  assert.equal((await listen(first.cursor)).alerts.length, 0);
  const start = performance.now();
  const burst = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      post({ title: String(i), topic: "number-1" }),
    ),
  );
  assert.equal(new Set(burst.map((p) => p.id)).size, 50);
  t.diagnostic(
    "50 concurrent HTTP posts in " +
      Math.round(performance.now() - start) +
      " ms locally",
  );
  let cursor = first.cursor,
    seen = new Set();
  do {
    let page = await listen(cursor);
    cursor = page.cursor;
    for (const e of page.alerts) seen.add(e.id);
    if (!page.more) break;
  } while (true);
  assert.equal(seen.size, 50);
  db.exec(
    "WITH RECURSIVE n(k) AS (VALUES(1) UNION ALL SELECT k+1 FROM n WHERE k<5000) INSERT INTO posts(author,session,kind,topic,title,body,created,nonce,fingerprint) SELECT 'oak','s','warning','other','test','test',0,'n'||k,'x' FROM n",
  );
  const last = await post({
    title: "urgent",
    topic: "number-1",
    kind: "warning",
  });
  const again = await connect("elm");
  const got = [];
  for (let i = 0; i < 12; i++) {
    const p = await again("listen", { session: b.session, after: cursor });
    cursor = p.cursor;
    got.push(...p.alerts);
    if (!p.more) break;
  }
  assert.deepEqual(
    got.map((p) => p.id),
    [last.id],
  );
  const sibling = await elm("arrive", {
    assignment: "Independent investigation",
  });
  await elm("write", {
    session: sibling.session,
    nonce: "sibling-nonce",
    title: "Test",
    body: "text",
    topic: "number-1",
    kind: "warning",
  });
  const privateNote = await elm("write", {
    session: sibling.session,
    nonce: "sibling-2",
    title: "For reviewer",
    body: "check",
    to: "elm",
    target: b.session,
  });
  const inbox = await listen(cursor);
  assert.deepEqual(
    inbox.alerts.map((e: any) => e.reason),
    ["topic", "letter"],
  );
  assert.equal(inbox.alerts[1].id, privateNote.id);
  assert.equal(
    (await elm("listen", { session: sibling.session, after: cursor })).alerts
      .length,
    0,
  );
  const heir = await elm("arrive", { assignment: "Successor" });
  assert.equal(
    (await elm("listen", { session: heir.session, after: cursor })).alerts
      .length,
    0,
  );
  assert.ok(
    (await elm("find", { view: "letters" })).items.some(
      (x: any) => x.id === privateNote.id,
    ),
  );
  await elm("follow", { session: b.session, mode: "quiet" });
  assert.equal((await listen()).alerts.length, 0);
  const q = await post({ title: "why", kind: "question" });
  await assert.rejects(ash("resolve", { id: q.id, closed: true }));
  await oak("resolve", { id: q.id, closed: true });
  assert.equal((await elm("find", { view: "questions" })).items.length, 0);
  await oak("depart", { session: a.session });
  await assert.rejects(post({ title: "retired" }));
});
