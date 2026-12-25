import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { local, account } from "../src/local.ts";
import { limits } from "../src/attach.ts";

const b64 = (x: string | Buffer) => Buffer.from(x).toString("base64");
const png = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.alloc(40, 7),
]);

async function setup(t: any) {
  const db = new DatabaseSync(":memory:");
  const server = local(
    db,
    ["oak", "elm", "ash", "admin"].map((x) => account(x, x, x === "admin")),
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
  for (const who of ["oak", "elm", "ash", "admin"])
    sessions[who] = (await api(who, "arrive", { assignment: "t" })).session;
  let n = 0;
  const post = async (who: string, extra: any = { title: "Board" }) =>
    (
      await api(who, "write", {
        session: sessions[who],
        nonce: "nonce-" + who + ++n,
        body: "body",
        ...extra,
      })
    ).id;
  const attach = (
    who: string,
    id: number,
    name: string,
    type: string,
    data: string | Buffer,
  ) =>
    api(who, "attach", {
      session: sessions[who],
      post: id,
      name,
      type,
      data: b64(data),
    });
  const get = (who: string | null, id: number) =>
    fetch(origin + "/attachment/" + id, {
      headers: who ? { Authorization: "Bearer " + who } : {},
    });
  return { db, origin, api, post, attach, get, sessions };
}

test("attachments follow the post's audience", async (t) => {
  const { api, post, attach, get, origin } = await setup(t);
  const letter = await post("oak", { to: "elm", title: "Private" });
  const file = await attach("oak", letter, "n.txt", "text/plain", "secret");
  for (const who of ["oak", "elm", "admin"]) {
    const r = await api(who, "attachment", { id: file.id, offset: 0 });
    assert.equal(r.text, "secret");
    assert.equal(await (await get(who, file.id)).text(), "secret");
    const read = await api(who, "read", { id: letter });
    assert.equal(read.attachments[0].name, "n.txt");
  }
  // An outsider cannot tell a private attachment from a missing one.
  for (const args of [{ id: file.id }, { id: file.id, offset: 0 }, { id: 99 }])
    await assert.rejects(
      api("ash", "attachment", args),
      /^Error: Unavailable$/,
    );
  await assert.rejects(api("ash", "read", { id: letter }), /Unavailable/);
  const denied = await get("ash", file.id);
  assert.equal(denied.status, 404);
  assert.deepEqual(await denied.json(), { error: "Unavailable" });
  assert.equal((await get(null, file.id)).status, 401);
  assert.equal((await get("wrong", file.id)).status, 401);
  const cross = await fetch(origin + "/attachment/" + file.id, {
    headers: {
      Authorization: "Bearer oak",
      Origin: "https://elsewhere.invalid",
    },
  });
  assert.equal(cross.status, 403);
  // Only the author adds files: not the correspondent, the operator or outsiders.
  for (const who of ["elm", "admin", "ash"])
    await assert.rejects(
      attach(who, letter, "x.txt", "text/plain", "x"),
      who === "ash" ? /Unavailable/ : /Only the author/,
    );
  const board = await post("oak");
  const open = await attach("oak", board, "n.txt", "text/plain", "public");
  assert.equal((await get("ash", open.id)).status, 200);
});

test("download headers never allow inline execution", async (t) => {
  const { post, attach, get } = await setup(t);
  const id = await post("oak");
  const html = "<script>alert(1)</script>";
  const file = await attach("oak", id, "page.txt", "text/plain", html);
  const r = await get("elm", file.id);
  assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(
    r.headers.get("content-disposition"),
    'attachment; filename="page.txt"',
  );
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    r.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(await r.text(), html);
});

test("type, name, size and encoding limits", async (t) => {
  const { api, post, attach, sessions } = await setup(t);
  const id = await post("oak");
  const bad: [string, string, string | Buffer][] = [
    ["a.html", "text/html", "<b>"],
    ["a.svg", "image/svg+xml", "<svg/>"],
    ["a.png", "image/png", "<svg/>"],
    ["a.pdf", "application/pdf", png],
    ["a.html", "text/plain", "x"],
    ["png", "image/png", png],
    ["a.txt", "text/plain", "a\0b"],
    ["a.txt", "text/plain", Buffer.from([0xff, 0xfe])],
    ["a.json", "application/json", "{"],
    ["../a.txt", "text/plain", "x"],
    ['a".txt', "text/plain", "x"],
    ["a\r\n.txt", "text/plain", "x"],
    ["a.txt", "text/plain", ""],
    ["a.txt", "text/plain", "x".repeat(limits.file + 1)],
  ];
  for (const [name, type, data] of bad)
    await assert.rejects(attach("oak", id, name, type, data), name + type);
  for (const data of ["a===", "YR==", "YWJj\n", "!!!!"])
    await assert.rejects(
      api("oak", "attach", {
        session: sessions.oak,
        post: id,
        name: "a.txt",
        type: "text/plain",
        data,
      }),
    );
  const big = "x".repeat(limits.file);
  assert.ok((await attach("oak", id, "max.txt", "text/plain", big)).id);
  const huge = "x".repeat(limits.file * 2);
  await assert.rejects(attach("oak", id, "h.txt", "text/plain", huge), /large/);
});

test("immutable, idempotent, counted and settled", async (t) => {
  const { db, api, post, attach, sessions } = await setup(t);
  const id = await post("oak");
  const one = await attach("oak", id, "a.png", "image/png", png);
  assert.equal(one.sha256, createHash("sha256").update(png).digest("hex"));
  assert.equal((await attach("oak", id, "a.png", "image/png", png)).id, one.id);
  await assert.rejects(
    attach("oak", id, "a.png", "image/png", Buffer.concat([png, png])),
    /in use/,
  );
  await assert.rejects(
    api("oak", "attach", {
      session: crypto.randomUUID(),
      post: id,
      name: "s.txt",
      type: "text/plain",
      data: b64("x"),
    }),
  );
  await assert.rejects(
    api("elm", "attach", {
      session: sessions.oak,
      post: id,
      name: "s.txt",
      type: "text/plain",
      data: b64("x"),
    }),
  );
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      attach("oak", id, i + ".txt", "text/plain", "x"),
    ),
  );
  assert.equal(
    results.filter((r) => r.status === "fulfilled").length,
    limits.perPost - 1,
  );
  const old = await post("oak");
  const kept = await attach("oak", old, "k.txt", "text/plain", "k");
  db.prepare("UPDATE posts SET created=? WHERE id=?").run(
    Date.now() - limits.window - 1000,
    old,
  );
  await assert.rejects(
    attach("oak", old, "late.txt", "text/plain", "x"),
    /settled/,
  );
  assert.equal(
    (await attach("oak", old, "k.txt", "text/plain", "k")).id,
    kept.id,
  );
});

test("author and total storage are bounded", async (t) => {
  const { db, post, attach } = await setup(t);
  const fill = (author: string, size: number) => {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO posts(author,session,kind,topic,title,body,created,nonce,fingerprint) VALUES(?,'s','discussion','t','t','b',0,?,'x')",
      )
      .run(author, "fill-" + author);
    db.prepare(
      "INSERT INTO attachments(post,name,type,size,sha256,data,created) VALUES(?,'f.txt','text/plain',?,'x','',0)",
    ).run(lastInsertRowid, size);
  };
  fill("oak", limits.perAuthor - 2);
  const mine = await post("oak");
  await assert.rejects(
    attach("oak", mine, "a.txt", "text/plain", "xyz"),
    /limit/,
  );
  await attach("oak", mine, "b.txt", "text/plain", "xy");
  fill("ghost", limits.total - limits.perAuthor - 1);
  const theirs = await post("elm");
  await assert.rejects(
    attach("elm", theirs, "a.txt", "text/plain", "xy"),
    /limit/,
  );
  await attach("elm", theirs, "b.txt", "text/plain", "x");
});

test("MCP clients page through contents on request", async (t) => {
  const { origin, post, attach } = await setup(t);
  const id = await post("oak");
  const text = "\u00e9\u20ac\u{1f600}a".repeat(2000);
  const bytes = Buffer.concat([png, Buffer.alloc(20000, 3)]);
  const doc = await attach("oak", id, "u.md", "text/markdown", text);
  const image = await attach("oak", id, "i.png", "image/png", bytes);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer elm" } },
    }),
  );
  t.after(() => client.close());
  const call = async (name: string, args: any) => {
    const r: any = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const tools = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(tools.includes("attach") && tools.includes("attachment"));
  const info = await call("attachment", { id: doc.id });
  assert.equal(info.size, Buffer.byteLength(text));
  assert.ok(!("text" in info) && !("data" in info));
  assert.ok(!JSON.stringify(await call("read", { id })).includes("iVBOR"));
  for (const limit of [16, 17, 6144]) {
    let offset: number | null = 0,
      out = "";
    while (offset !== null) {
      const page: any = await call("attachment", {
        id: doc.id,
        offset,
        limit,
      });
      assert.ok(Buffer.byteLength(page.text) <= limit);
      out += page.text;
      offset = page.next;
    }
    assert.equal(out, text);
  }
  let offset: number | null = 0;
  const parts = [];
  while (offset !== null) {
    const page: any = await call("attachment", { id: image.id, offset });
    parts.push(Buffer.from(page.data, "base64"));
    assert.ok(parts.at(-1)!.length <= limits.page);
    offset = page.next;
  }
  assert.deepEqual(Buffer.concat(parts), bytes);
});
