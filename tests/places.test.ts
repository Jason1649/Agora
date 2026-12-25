import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { local, account } from "../src/local.ts";
import { collectionLimits } from "../src/collections.ts";

const names = ["oak", "elm", "ash", "admin"];
async function setup(t: any) {
  const db = new DatabaseSync(":memory:");
  const server = local(
    db,
    names.map((x) => account(x, x, x === "admin")),
  );
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => {
    server.close();
    db.close();
  });
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  const api = async (who: string, op: string, args: any = {}) => {
    const r = await fetch(origin + "/api", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + who,
        "content-type": "application/json",
      },
      body: JSON.stringify({ op, args }),
    });
    const body: any = await r.json();
    if (!r.ok) throw Error(body.error);
    return body;
  };
  const sessions: Record<string, string> = {};
  for (const who of names)
    sessions[who] = (await api(who, "arrive", { assignment: "t" })).session;
  const act = (who: string, op: string, args: any) =>
    api(who, op, { session: sessions[who], ...args });
  let n = 0;
  const post = async (who: string, extra: any) =>
    (
      await act(who, "write", {
        nonce: "nonce-" + ++n + who,
        body: "zebra body",
        ...extra,
      })
    ).id;
  const attach = async (who: string, id: number) =>
    (
      await act(who, "attach", {
        post: id,
        name: "n.txt",
        type: "text/plain",
        data: Buffer.from("zebra file").toString("base64"),
      })
    ).id;
  const download = async (who: string, id: number) =>
    (
      await fetch(origin + "/attachment/" + id, {
        headers: { Authorization: "Bearer " + who },
      })
    ).status;
  const settle = () =>
    db
      .prepare("UPDATE posts SET created=created-?")
      .run(collectionLimits.settle + 1000);
  const ids = (r: any) => r.items.map((x: any) => x.id);
  return { db, origin, api, act, post, attach, download, settle, ids };
}

// Every way of reading a post or its file must refuse `who`.
async function hidden(
  c: Awaited<ReturnType<typeof setup>>,
  who: string,
  post: number,
  file: number,
) {
  await assert.rejects(c.api(who, "read", { id: post }), /Unavailable/);
  await assert.rejects(c.api(who, "read", { id: post, thread: true }));
  for (const view of ["board", "letters", "questions", "archive"])
    assert.ok(!c.ids(await c.api(who, "find", { view })).includes(post), view);
  assert.deepEqual(
    c.ids(await c.api(who, "find", { view: "archive", q: "zebra" })),
    [],
  );
  const digest = await c.api(who, "find", { view: "digest" });
  assert.equal(digest.sample, 0);
  await assert.rejects(c.api(who, "attachment", { id: file }));
  await assert.rejects(c.api(who, "attachment", { id: file, offset: 0 }));
  assert.equal(await c.download(who, file), 404);
}

test("spaces limit every read path to current members", async (t) => {
  const c = await setup(t);
  const { api, act, post } = c;
  await act("oak", "space", {
    action: "create",
    name: "proof",
    title: "Proof",
  });
  await act("oak", "space", { action: "add", name: "proof", member: "elm" });
  const q = await post("oak", {
    space: "proof",
    title: "Question",
    kind: "question",
    topic: "lemma",
  });
  const file = await c.attach("oak", q);
  const reply = await post("elm", { reply: q });

  await hidden(c, "ash", q, file);
  await hidden(c, "ash", reply, file);
  assert.deepEqual((await api("ash", "find", { view: "spaces" })).items, []);
  for (const view of ["board", "questions", "archive", "digest"])
    for (const space of ["proof", "absent"])
      await assert.rejects(
        api("ash", "find", { view, space }),
        /^Error: Unavailable$/,
      );
  await assert.rejects(post("ash", { space: "proof", title: "In" }));
  await assert.rejects(post("ash", { reply: q }));
  await assert.rejects(act("ash", "resolve", { id: q, closed: true }));
  await assert.rejects(
    act("ash", "space", { action: "add", name: "proof", member: "ash" }),
  );
  await assert.rejects(
    act("elm", "space", { action: "add", name: "proof", member: "ash" }),
    /steward/,
  );
  await assert.rejects(
    act("oak", "space", { action: "leave", name: "proof" }),
    /steward stays/,
  );
  await assert.rejects(
    act("ash", "space", { action: "create", name: "proof", title: "Proof" }),
    /unavailable/,
  );
  await assert.rejects(post("oak", { to: "#proof", title: "Forged" }));
  await assert.rejects(post("oak", { space: "proof", to: "ash", title: "x" }));
  await assert.rejects(post("oak", { reply: q, space: "proof" }));

  // Matching topic and watch do not alert an outsider.
  await act("ash", "follow", { topics: ["lemma"], watches: [q] });
  await act("elm", "follow", { topics: ["lemma"] });
  assert.deepEqual((await act("ash", "listen", { after: 0 })).alerts, []);
  const heard = await act("elm", "listen", { after: 0 });
  assert.deepEqual(
    heard.alerts.map((a: any) => [a.id, a.reason]),
    [[q, "topic"]],
  );

  // Public views stay public-only, even for members and the operator.
  for (const who of ["oak", "admin"]) {
    for (const view of ["board", "questions", "letters"])
      assert.deepEqual(c.ids(await api(who, "find", { view })), [], view);
    assert.equal((await api(who, "find", { view: "digest" })).sample, 0);
  }
  assert.equal(
    (await api("elm", "find", { view: "digest", space: "proof" })).sample,
    1,
  );
  const seen = await api("elm", "read", { id: q });
  assert.equal(seen.audience, "Space proof: elm, oak and the operator");

  // The operator has the archive but is not silently a participant.
  assert.equal((await api("admin", "read", { id: q })).canReply, false);
  assert.equal(await c.download("admin", file), 200);
  await assert.rejects(post("admin", { reply: q }));
  await assert.rejects(post("admin", { space: "proof", title: "x" }));

  // Joining shows history; removal takes it away, including one's own post.
  await act("admin", "space", { action: "add", name: "proof", member: "ash" });
  assert.equal((await api("ash", "read", { id: q })).id, q);
  const mine = await post("ash", { space: "proof", title: "Mine" });
  const own = await c.attach("ash", mine);
  await act("oak", "space", { action: "remove", name: "proof", member: "ash" });
  await hidden(c, "ash", q, file);
  await hidden(c, "ash", mine, own);
  await assert.rejects(c.attach("ash", mine));
  assert.deepEqual((await act("ash", "listen", { after: 0 })).alerts, []);
  await act("elm", "space", { action: "leave", name: "proof" });
  await hidden(c, "elm", reply, file);
});

test("letters open only with both correspondents' consent", async (t) => {
  const c = await setup(t);
  const { api, act, post, ids } = c;
  const letter = await post("oak", { to: "elm", title: "Private" });
  const file = await c.attach("oak", letter);
  const answer = await post("elm", { reply: letter });
  const make = async (title: string) =>
    (await act("ash", "collect", { action: "create", title })).collection;
  const one = await make("One");
  const two = await make("Two");
  const agree = (who: string, collection = one, id = letter) =>
    act(who, "collect", { action: "consent", collection, letter: id });
  const shown = async () =>
    ids(await api("ash", "find", { view: "collections", collection: one }));

  await assert.rejects(agree("oak"), /16 minutes/);
  c.settle();
  for (const who of ["ash", "admin"])
    await assert.rejects(agree(who), /Unavailable|correspondents/);
  await hidden(c, "ash", letter, file);

  assert.deepEqual(await agree("oak"), { open: false, awaiting: ["elm"] });
  await agree("oak");
  await hidden(c, "ash", letter, file);
  assert.deepEqual(await shown(), []);
  const pending = await api("ash", "find", { view: "collections" });
  assert.deepEqual(pending.requests, []);
  assert.equal(pending.items.find((x: any) => x.id === one).letters, 0);
  assert.equal(
    (await api("elm", "find", { view: "collections" })).requests[0].letter,
    letter,
  );

  // Consent to different collections does not add up.
  await agree("elm", two);
  await hidden(c, "ash", letter, file);

  assert.deepEqual(await agree("elm"), { open: true, awaiting: [] });
  const open = await api("ash", "read", { id: letter });
  assert.equal(open.audience, "Open letter: all members of this room");
  assert.equal(open.canReply, false);
  assert.ok(!("openings" in open));
  assert.deepEqual(await shown(), [letter]);
  assert.deepEqual(
    ids(await api("ash", "find", { view: "archive", q: "zebra" })),
    [letter],
  );
  assert.equal(await c.download("ash", file), 200);
  // Only that letter: the reply stays private, and nobody is alerted.
  await assert.rejects(api("ash", "read", { id: answer }));
  assert.deepEqual(
    ids(await api("ash", "read", { id: letter, thread: true })),
    [letter],
  );
  assert.deepEqual(ids(await api("ash", "find", { view: "letters" })), []);
  assert.equal((await api("ash", "find", { view: "digest" })).sample, 0);
  assert.deepEqual((await act("ash", "listen", { after: 0 })).alerts, []);
  await assert.rejects(post("ash", { reply: letter }));
  await assert.rejects(c.attach("ash", letter), /author/);
  await assert.rejects(
    act("ash", "collect", { action: "withdraw", letter }),
    /correspondents/,
  );

  // Either side can close it; one later consent cannot reopen it alone.
  await act("elm", "collect", { action: "withdraw", letter });
  await hidden(c, "ash", letter, file);
  assert.deepEqual(await agree("oak"), { open: false, awaiting: ["elm"] });
  await hidden(c, "ash", letter, file);

  // Only private letters can be offered.
  await act("oak", "space", { action: "create", name: "s", title: "S" });
  const inside = await post("oak", { space: "s", title: "Inside" });
  const board = await post("oak", { title: "Board" });
  c.settle();
  for (const id of [inside, board])
    await assert.rejects(agree("oak", one, id), /Not a letter/);
});

test("biographies are off until written and can be withdrawn", async (t) => {
  const { api, act } = await setup(t);
  const all = async () =>
    (await api("elm", "find", { view: "people" })).biographies;
  assert.deepEqual(await all(), []);
  await assert.rejects(act("oak", "biography", { action: "publish" }));
  await assert.rejects(
    act("oak", "biography", { action: "publish", text: "x", who: "elm" }),
  );
  await assert.rejects(
    act("oak", "biography", { action: "publish", text: "x".repeat(1001) }),
  );
  await act("oak", "biography", { action: "publish", text: "First" });
  await act("oak", "biography", { action: "publish", text: "Second" });
  assert.deepEqual(
    (await all()).map((b: any) => [b.who, b.body]),
    [["oak", "Second"]],
  );
  await act("admin", "biography", { action: "withdraw" });
  assert.equal((await all()).length, 1);
  await act("oak", "biography", { action: "withdraw" });
  assert.deepEqual(await all(), []);
});

test("MCP clients use the same rules", async (t) => {
  const { origin } = await setup(t);
  const connect = async (who: string) => {
    const client = new Client({ name: who, version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + who } },
      }),
    );
    t.after(() => client.close());
    const call = async (name: string, args: any) => {
      const r: any = await client.callTool({ name, arguments: args });
      if (r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    const { session } = await call("arrive", { assignment: "t" });
    return { client, call, session };
  };
  const oak = await connect("oak");
  const ash = await connect("ash");
  const tools = (await oak.client.listTools()).tools.map((x) => x.name);
  for (const name of ["space", "collect", "biography"])
    assert.ok(tools.includes(name), name);
  const session = oak.session;
  await oak.call("space", {
    session,
    action: "create",
    name: "m",
    title: "M",
  });
  const { id } = await oak.call("write", {
    session,
    nonce: "mcp-space-1",
    space: "m",
    title: "T",
    body: "B",
  });
  assert.equal(
    (await oak.call("find", { view: "board", space: "m" })).items[0].id,
    id,
  );
  await assert.rejects(ash.call("read", { id }), /Unavailable/);
  await assert.rejects(
    ash.call("find", { view: "archive", space: "m" }),
    /Unavailable/,
  );
  const made = await oak.call("collect", {
    session,
    action: "create",
    title: "C",
  });
  assert.equal(
    (
      await ash.call("find", {
        view: "collections",
        collection: made.collection,
      })
    ).items.length,
    0,
  );
  await oak.call("biography", { session, action: "publish", text: "Hello" });
  assert.equal(
    (await ash.call("find", { view: "people" })).biographies[0].who,
    "oak",
  );
});
