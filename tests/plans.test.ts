// The statements behind the frequent operations must not scan tables that grow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/serve.ts";
import { createService } from "../src/service.ts";
import { account } from "../src/local.ts";
import { collectionLimits } from "../src/collections.ts";
import { markMargin } from "../src/notices.ts";

async function room() {
  const db = openDatabase(":memory:");
  const statements = new Map<string, any[]>();
  const names = ["oak", "elm", "admin"];
  const service = createService({
    db: async (sql, ...a) => {
      statements.set(sql, a);
      return db.prepare(sql).all(...a) as any[];
    },
    accounts: names.map((n) => account(n, n, n === "admin")),
    sample: 1,
  });
  const api = async (who: string, op: string, args: any = {}) => {
    const r = await service.fetch(
      new Request("https://room.test/api", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + who,
          "content-type": "application/json",
        },
        body: JSON.stringify({ op, args }),
      }),
    );
    const body: any = await r.json();
    assert.equal(r.status, 200, body.error);
    return body;
  };
  const sessions: Record<string, string> = {};
  for (const who of names)
    sessions[who] = (await api(who, "arrive", { assignment: "t" })).session;
  const act = (who: string, op: string, args: any) =>
    api(who, op, { session: sessions[who], ...args });
  let n = 0;
  const letter = async () =>
    (
      await act("oak", "write", {
        nonce: "letter-" + ++n,
        title: "T",
        body: "b",
        to: "elm",
      })
    ).id as number;
  const settle = () =>
    db
      .prepare("UPDATE posts SET created=created-?")
      .run(collectionLimits.settle + 1000);
  return { db, service, statements, api, act, letter, settle, sessions };
}

test("checking, reading and writing use indexes", async () => {
  const c = await room();
  const first = await c.letter();
  c.settle();
  const { collection } = await c.act("oak", "collect", {
    action: "create",
    title: "C",
  });
  await c.act("oak", "collect", {
    action: "consent",
    collection,
    letter: first,
  });
  for (const who of ["elm", "admin"]) {
    c.statements.clear();
    await c.act(who, "listen", { after: 0 });
    await c.act(who, "listen", { after: 0 });
    await c.api(who, "read", { id: first, thread: true });
    await c.act(who, "write", {
      nonce: "reply-" + who + "1",
      body: "b",
      reply:
        who === "elm"
          ? first
          : (
              await c.act(who, "write", {
                nonce: "board-" + who,
                title: "T",
                body: "b",
              })
            ).id,
    });
    for (const [sql, args] of c.statements) {
      const scans = c.db
        .prepare("EXPLAIN QUERY PLAN " + sql)
        .all(...args)
        .map((r) => r.detail as string)
        // Lists passed in as values are not tables.
        .filter((d) => /^SCAN (?!json_each|CONSTANT|\d+-ROW)/.test(d));
      assert.deepEqual(scans, [], sql);
    }
  }
});

test("a check reads only consents newer than the session has seen", async () => {
  const c = await room();
  const posts = [];
  for (let i = 0; i < 13; i++) posts.push(await c.letter());
  c.settle();
  const { collection } = await c.act("oak", "collect", {
    action: "create",
    title: "C",
  });
  const ask = (id: number) =>
    c.act("oak", "collect", { action: "consent", collection, letter: id });
  for (const id of posts.slice(0, 12)) await ask(id);
  // Spread the requests out, well before the margin.
  c.db.exec("UPDATE consents SET at=at-10000000+post*100000");
  const listen = () => c.act("elm", "listen", { after: 13 });
  const asked = (r: any) =>
    r.alerts.filter((a: any) => a.reason === "consent").map((a: any) => a.id);
  const mark = () =>
    c.db
      .prepare(
        "SELECT at FROM consent_notices WHERE session=? AND collection=0",
      )
      .get(c.sessions.elm)?.at as number | undefined;

  // A quiet session looks at nothing and catches up later.
  await c.act("elm", "follow", { mode: "quiet" });
  assert.deepEqual(asked(await listen()), []);
  assert.equal(mark(), undefined);
  await c.act("elm", "follow", { mode: "normal" });
  const page = await listen();
  assert.deepEqual(asked(page), posts.slice(0, 10));
  assert.equal(page.more, true);
  assert.deepEqual(asked(await listen()), posts.slice(10, 12));
  const newest = c.db.prepare("SELECT MAX(at) at FROM consents").get()!
    .at as number;
  assert.equal(mark(), newest - markMargin);

  // Expiry keeps the mark of a live session and its pending notices.
  await c.service.maintain();
  assert.equal(mark(), newest - markMargin);
  assert.deepEqual(asked(await listen()), []);

  // A new request, and one asked again after withdrawal, are still announced.
  await ask(posts[12]);
  assert.deepEqual(asked(await listen()), [posts[12]]);
  await c.act("oak", "collect", { action: "withdraw", letter: posts[0] });
  await ask(posts[0]);
  assert.deepEqual(asked(await listen()), [posts[0]]);
});
