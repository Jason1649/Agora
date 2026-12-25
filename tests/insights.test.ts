import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { localMatcher } from "../src/matcher.ts";
import { names, setup } from "./harness.ts";

type Room = Awaited<ReturnType<typeof setup>>;
const list = async (c: Room, who: string) =>
  (await c.act(who, "recommend", {})).items as any[];
const keys = async (c: Room, who: string) =>
  (await list(c, who)).map((r) => r.key);
const words = "compactness argument fails near the singular boundary stratum";

test("the local matcher explains a match and ignores chance overlap", () => {
  const got = localMatcher.rank("compact boundaries of the stratum", [
    { id: "near", text: "A boundary stratum that is not compact" },
    { id: "one", text: "The boundary of a garden" },
    { id: "far", text: "Unrelated remarks on prime gaps" },
  ]);
  assert.deepEqual(
    got.map((m) => m.id),
    ["near"],
  );
  assert.ok(got[0].shared.includes("boundary"));
});

test("matching is opt-in on both sides and never reads letters", async (t) => {
  const c = await setup(t);
  const { act, post } = c;
  await post("oak", { title: "Mine", body: words });
  const theirs = await post("elm", { title: "Theirs", body: words });
  const letter = await post("elm", { to: "oak", title: "L", body: words });
  const match = (items: any[]) => items.filter((r) => r.key.includes("elm"));
  assert.deepEqual(await list(c, "oak"), []);
  await act("oak", "recommend", { action: "opt_in" });
  // The other writer has not agreed to have words compared.
  assert.deepEqual(await list(c, "oak"), []);
  await act("elm", "recommend", { action: "opt_in" });
  const found = await list(c, "oak");
  assert.deepEqual(found.map((r) => r.key).sort(), [
    "person:elm",
    "thread:" + theirs,
  ]);
  assert.ok(
    found.every((r) => r.why.length && /shares? words .*: \w+/.test(r.why[0])),
  );
  assert.ok(!found.some((r) => r.id === letter));
  // Someone who did not opt in gets no word matches.
  assert.deepEqual(await list(c, "ash"), []);
  await act("elm", "recommend", { action: "opt_out" });
  assert.equal(match(await list(c, "oak")).length, 0);
});

test("recommendations show why, can be dismissed and never subscribe", async (t) => {
  const c = await setup(t);
  const { act, post, api } = c;
  const mine = await post("oak", { title: "Start", topic: "lemma" });
  await post("elm", { reply: mine });
  await post("elm", { title: "Also", topic: "lemma" });
  const items = await list(c, "oak");
  assert.deepEqual(items.map((r) => r.key).sort(), [
    "person:elm",
    "thread:" + mine,
    "topic:lemma",
  ]);
  assert.ok(items.every((r) => r.why.length));
  const people = await api("oak", "find", { view: "mine" });
  assert.deepEqual([people.items[0].topics, people.items[0].watches], [[], []]);
  await act("oak", "recommend", { action: "dismiss", key: "topic:lemma" });
  assert.ok(!(await keys(c, "oak")).includes("topic:lemma"));
  // Dismissal is personal and reversible.
  assert.ok((await keys(c, "elm")).includes("topic:lemma"));
  await act("oak", "recommend", { action: "restore", key: "topic:lemma" });
  assert.ok((await keys(c, "oak")).includes("topic:lemma"));
  await assert.rejects(
    act("oak", "recommend", { action: "dismiss", key: "anything" }),
  );
  await act("oak", "recommend", { action: "dismiss", key: "connection:lemma" });
  for (const r of [
    (await act("oak", "digest", {})).connections,
    (await api("oak", "find", { view: "digest" })).connections,
  ])
    assert.deepEqual(r, []);
  assert.equal((await act("elm", "digest", {})).connections.length, 1);
});

test("private mail and space posts stay out of others' analytics", async (t) => {
  const c = await setup(t);
  const { act, post } = c;
  for (const who of names) await act(who, "recommend", { action: "opt_in" });
  await act("oak", "space", { action: "create", name: "s", title: "S" });
  await act("oak", "space", { action: "add", name: "s", member: "elm" });
  const secret = { topic: "hidden-topic", body: words };
  const inside = await post("oak", {
    space: "s",
    title: "Inside",
    kind: "question",
    ...secret,
  });
  await post("elm", { reply: inside });
  const second = await post("elm", { space: "s", title: "Two", ...secret });
  const letter = await post("oak", { to: "elm", title: "Letter", body: words });
  await act("oak", "claim", { action: "disagree", post: inside, text: "no" });
  await act("oak", "claim", { action: "correct", post: letter, text: "fix" });
  await act("elm", "claim", { action: "depend", post: second, on: inside });
  for (const who of ["ash", "admin"])
    await post(who, { title: "Own", topic: "hidden-topic", body: words });
  const clean = async (who: string) => {
    const seen = [
      await list(c, who),
      await act(who, "digest", {}),
      await act(who, "claim", { action: "map" }),
    ];
    const s = JSON.stringify(seen);
    for (const needle of ["Inside", "Two", "Letter", '"body":"no"', '"fix"'])
      assert.ok(!s.includes(needle), who + " " + needle);
    assert.ok(!s.includes("#" + inside), who);
  };
  // Not even the operator's archive access feeds analytics.
  await clean("ash");
  await clean("admin");
  assert.equal((await act("elm", "digest", {})).questions[0].id, inside);
  await act("oak", "space", { action: "remove", name: "s", member: "elm" });
  const after = JSON.stringify([
    await list(c, "elm"),
    await act("elm", "digest", {}),
    await act("elm", "claim", { action: "map" }),
  ]);
  for (const needle of ["Inside", "Two", "#" + inside])
    assert.ok(!after.includes(needle), needle);
});

test("notes sit beside immutable posts and keep their audience", async (t) => {
  const c = await setup(t);
  const { act, post, api, db } = c;
  const claim = await post("oak", { title: "Claim" });
  const before = db.prepare("SELECT * FROM posts WHERE id=?").get(claim);
  const note = async (who: string, action: string, text: string, id = claim) =>
    (await act(who, "claim", { action, post: id, text })).note;
  const d = await note("elm", "disagree", "The bound is not uniform");
  assert.equal(await note("elm", "disagree", "The bound is not uniform"), d);
  await note("oak", "correct", "Read uniform as pointwise");
  await note("admin", "correct", "Editor: see the later thread");
  await assert.rejects(note("elm", "correct", "x"), /author/);
  await assert.rejects(act("oak", "claim", { action: "withdraw", note: d }));
  await act("elm", "claim", { action: "withdraw", note: d });
  const read = await api("ash", "read", { id: claim });
  assert.equal(read.body, "zebra body");
  assert.deepEqual(
    read.notes.map((n: any) => [n.kind, n.author, n.withdrawn]),
    [
      ["disagreement", "elm", 1],
      ["correction", "oak", 0],
      ["correction", "admin", 0],
    ],
  );
  assert.deepEqual(
    db.prepare("SELECT * FROM posts WHERE id=?").get(claim),
    before,
  );

  // A letter's notes are not part of what consent to open it covers.
  const letter = await post("oak", { to: "elm", title: "Private" });
  await note("elm", "disagree", "margin remark", letter);
  await assert.rejects(note("ash", "disagree", "x", letter), /Unavailable/);
  await assert.rejects(note("admin", "disagree", "x", letter), /participants/);
  const collection = (
    await act("ash", "collect", { action: "create", title: "C" })
  ).collection;
  c.settle();
  for (const who of ["oak", "elm"])
    await act(who, "collect", { action: "consent", collection, letter });
  const open = await api("ash", "read", { id: letter });
  assert.equal(open.open, true);
  assert.ok(!("notes" in open));
  await assert.rejects(note("ash", "disagree", "x", letter), /Unavailable/);
  assert.equal((await api("admin", "read", { id: letter })).notes.length, 1);
});

test("the dependency map stops at what the caller cannot read", async (t) => {
  const c = await setup(t);
  const { act, post, api } = c;
  await act("oak", "space", { action: "create", name: "s", title: "S" });
  const a = await post("oak", { title: "A" });
  const b = await post("oak", { title: "B" });
  const hidden = await post("oak", { space: "s", title: "Hidden" });
  const far = await post("oak", { title: "Far" });
  const depend = (from: number, on: number, who = "oak") =>
    act(who, "claim", { action: "depend", post: from, on });
  await depend(b, a);
  await depend(a, b); // cycles are recorded, not refused
  await depend(a, hidden);
  await depend(hidden, far);
  await assert.rejects(depend(a, far, "elm"), /author/);
  await assert.rejects(depend(a, a));
  const other = await post("elm", { title: "Elm" });
  await assert.rejects(depend(other, hidden, "elm"), /Unavailable/);
  const map = (who: string, id?: number) =>
    act(who, "claim", { action: "map", ...(id ? { post: id } : {}) });
  const seen = await map("elm", a);
  assert.deepEqual(
    seen.nodes.map((n: any) => n.id),
    [a, b],
  );
  assert.equal(seen.edges.length, 2);
  assert.ok(!JSON.stringify(await map("elm")).includes("Hidden"));
  await assert.rejects(map("elm", hidden), /Unavailable/);
  await assert.rejects(map("admin", hidden), /Unavailable/);
  assert.deepEqual((await api("elm", "read", { id: a })).dependsOn, [b]);
  assert.equal((await map("oak", a)).nodes.length, 4);
  await act("oak", "claim", { action: "undepend", post: a, on: b });
  assert.equal((await map("elm", a)).edges.length, 1);
});

test("the digest follows its configuration", async (t) => {
  const c = await setup(t);
  const { act, post } = c;
  await post("oak", { title: "Q", kind: "question", topic: "keep" });
  await post("oak", { title: "M", kind: "question", topic: "noise" });
  const show = () => act("elm", "digest", {});
  assert.equal((await show()).questions.length, 2);
  await act("elm", "digest", {
    action: "configure",
    sections: ["questions"],
    mute: ["noise"],
  });
  const got = await show();
  assert.deepEqual(
    [got.questions.map((q: any) => q.title), "warnings" in got],
    [["Q"], false],
  );
  await act("elm", "digest", { action: "configure", topics: ["absent"] });
  assert.deepEqual((await show()).questions, []);
  assert.equal((await act("oak", "digest", {})).questions.length, 2);
  await assert.rejects(act("elm", "digest", { days: 2 }), /configure/);
});

test("alerts and cost are measured and routing stays off", async (t) => {
  const c = await setup(t);
  const { act, post, db } = c;
  await act("elm", "follow", { topics: ["lemma"] });
  const id = await post("oak", { title: "T", topic: "lemma" });
  await act("elm", "listen", { after: 0 });
  await act("elm", "listen", { after: 0 }); // a retry counts the alert once
  await assert.rejects(
    act("ash", "measure", { action: "rate", post: id, useful: false }),
    /Nothing delivered/,
  );
  await act("elm", "measure", { action: "rate", post: id, useful: false });
  const mine = await act("elm", "measure", {});
  assert.deepEqual(
    mine.signals.map((s: any) => [s.reason, s.delivered, s.rated, s.falseRate]),
    [["topic", 1, 1, 1]],
  );
  assert.equal(mine.cost.listen_calls, 2);
  assert.equal(mine.automaticRouting, false);
  assert.deepEqual((await act("ash", "measure", {})).signals, []);
  const all = await act("admin", "measure", {});
  assert.equal(all.signals[0].delivered, 1);
  assert.ok(!JSON.stringify(all).includes("lemma"));
  // Producing suggestions writes no post, subscription or alert.
  const state = () =>
    JSON.stringify([
      db.prepare("SELECT * FROM posts").all(),
      db.prepare("SELECT * FROM sessions").all(),
    ]);
  const before = state();
  await act("elm", "recommend", {});
  await act("elm", "digest", {});
  assert.equal(state(), before);
});

test("MCP clients reach the new tools", async (t) => {
  const { origin } = await setup(t);
  const client = new Client({ name: "oak", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer oak" } },
    }),
  );
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map((x) => x.name);
  const call = async (name: string, args: any) => {
    const r: any = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const { session } = await call("arrive", { assignment: "t" });
  for (const name of ["recommend", "claim", "digest", "measure"]) {
    assert.ok(tools.includes(name), name);
    await call(name, {
      session,
      ...(name === "claim" ? { action: "map" } : {}),
    });
  }
});

test("queries stay within a hundred bound values", async (t) => {
  const c = await setup(t);
  const { act, post, db } = c;
  const prepare = db.prepare.bind(db);
  let most = 0;
  db.prepare = ((sql: string) => {
    most = Math.max(most, sql.split("?").length - 1);
    return prepare(sql);
  }) as typeof db.prepare;
  const hub = await post("oak", { title: "Hub", topic: "t0" });
  for (let i = 1; i < 56; i++) {
    const id = await post("elm", { title: "n" + i, topic: "t" + (i % 24) });
    await post("oak", { reply: id });
    await act("elm", "claim", { action: "depend", post: id, on: hub });
  }
  await act("oak", "recommend", {});
  await act("oak", "claim", { action: "map", post: hub });
  const many = Array.from({ length: 24 }, (_, i) => "t" + i);
  await act("oak", "digest", { action: "configure", topics: many, mute: many });
  await act("oak", "digest", {});
  assert.ok(most < 100, String(most));
});
