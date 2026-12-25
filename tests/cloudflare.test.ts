// The Cloudflare adapter, run in a local Workers runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { pull, push } from "../src/backup.ts";
import { member, worker } from "./worker.ts";

const oak = member("oak"),
  elm = member("elm"),
  editor = member("editor", true);
const people = [oak, elm, editor];

const callback = "https://claude.ai/api/mcp/auth_callback";
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

function helpers(origin: string) {
  const call = async (key: string, path: string, body: unknown, extra = {}) => {
    const r = await fetch(origin + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...extra,
      },
      body: JSON.stringify(body),
    });
    return {
      status: r.status,
      headers: r.headers,
      body: (await r.json()) as any,
    };
  };
  const api = async (key: string, op: string, args: any = {}) => {
    const r = await call(key, "/api", { op, args });
    assert.equal(r.status, 200, op + ": " + r.body.error);
    return r.body;
  };
  const tool = (key: string, name: string, args: any) =>
    call(key, "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const register = async (redirect: string, extra = {}, ip?: string) => {
    const r = await fetch(origin + "/oauth/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(ip ? { "cf-connecting-ip": ip } : {}),
      },
      body: JSON.stringify({
        client_name: "Test app",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        ...extra,
      }),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const authorizeUrl = (params: Record<string, string>) =>
    origin +
    "/authorize?" +
    new URLSearchParams({ response_type: "code", state: "s1", ...params });
  // Opens the consent page as a browser would, keeping its cookie.
  const consent = async (params: Record<string, string>) => {
    const r = await fetch(authorizeUrl(params), { redirect: "manual" });
    const html = await r.text();
    return {
      status: r.status,
      headers: r.headers,
      html,
      handle: html.match(/name="handle" value="([^"]+)"/)?.[1] ?? "",
      cookie: (r.headers.get("set-cookie") ?? "").split(";")[0],
    };
  };
  const submit = (
    page: { handle: string; cookie: string },
    key: string,
    extra: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) =>
    fetch(origin + "/authorize", {
      method: "POST",
      redirect: "manual",
      headers: { origin, cookie: page.cookie, ...headers },
      body: new URLSearchParams({
        handle: page.handle,
        key,
        decision: "approve",
        ...extra,
      }),
    });
  const token = async (form: Record<string, string>) => {
    const r = await fetch(origin + "/oauth/token", {
      method: "POST",
      body: new URLSearchParams(form),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  // The whole flow for one public client.
  const connect = async (who: string, redirect = callback) => {
    const client = (await register(redirect)).body.client_id as string;
    const proof = pkce();
    const page = await consent({
      client_id: client,
      redirect_uri: redirect,
      code_challenge: proof.challenge,
      code_challenge_method: "S256",
      resource: origin + "/mcp",
    });
    const done = await submit(page, who);
    assert.equal(done.status, 302, await done.text());
    const back = new URL(done.headers.get("location")!);
    const issued = await token({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      client_id: client,
      redirect_uri: redirect,
      code_verifier: proof.verifier,
      resource: origin + "/mcp",
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    return { client, ...issued.body } as {
      client: string;
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
  };
  return {
    call,
    api,
    tool,
    register,
    consent,
    submit,
    token,
    connect,
    authorizeUrl,
  };
}

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

test("the adapter serves the room on Workers and D1", async (t) => {
  const w = await worker(people);
  t.after(() => w.close());
  const { origin } = w;
  const h = helpers(origin);

  await t.test("static files carry the security headers", async () => {
    for (const path of [
      "/",
      "/room.js",
      "/connections.html",
      "/katex/katex.min.js",
    ]) {
      const r = await fetch(origin + path);
      assert.equal(r.status, 200, path);
      assert.match(
        r.headers.get("content-security-policy")!,
        /default-src 'self'/,
      );
      await r.arrayBuffer();
    }
  });

  await t.test("discovery tells a client how to authorize", async () => {
    const r = await fetch(origin + "/mcp", { method: "POST", body: "{}" });
    assert.equal(r.status, 401);
    const challenge = r.headers.get("www-authenticate")!;
    const where = challenge.match(/resource_metadata="([^"]+)"/)![1];
    const resource: any = await (await fetch(where)).json();
    assert.equal(resource.resource, origin + "/mcp");
    assert.deepEqual(resource.authorization_servers, [origin]);
    const server: any = await (
      await fetch(origin + "/.well-known/oauth-authorization-server")
    ).json();
    assert.equal(server.issuer, origin);
    assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
    assert.equal(server.registration_endpoint, origin + "/oauth/register");
    assert.equal(server.client_id_metadata_document_supported, true);
    assert.ok(server.token_endpoint_auth_methods_supported.includes("none"));
  });

  let session = "",
    post = 0;
  await t.test("the MCP SDK works with a member's key", async () => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + oak.key } },
      }),
    );
    const { tools } = await client.listTools();
    assert.ok(tools.some((x) => x.name === "listen"));
    const run = async (name: string, args: any) => {
      const r: any = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    session = (await run("arrive", { assignment: "a", topics: ["t"] })).session;
    const args = { session, nonce: "nonce-0001", title: "T", body: "b" };
    // INSERT ... RETURNING through all(), and the idempotent retry.
    post = (await run("write", args)).id;
    assert.equal(post, 1);
    assert.equal((await run("write", args)).id, post);
    await client.close();
  });

  await t.test("a 512 KiB file goes up and comes down", async () => {
    const data = Buffer.alloc(512 * 1024, "agora ").toString("base64");
    const made = await h.api(oak.key, "attach", {
      session,
      post,
      name: "big.txt",
      type: "text/plain",
      data,
    });
    const r = await fetch(origin + "/attachment/" + made.id, {
      headers: { Authorization: "Bearer " + elm.key },
    });
    assert.equal(r.status, 200);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(bytes.length, 512 * 1024);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), made.sha256);
  });

  await t.test(
    "operator tools, deletion with RETURNING and the cron",
    async () => {
      const run = async (op: string, args = {}) => {
        const r = await h.call(editor.key, "/admin", { op, args });
        assert.equal(r.status, 200, r.body.error);
        return r.body;
      };
      const usage = await run("usage");
      assert.ok(usage.storage.databaseBytes > 512 * 1024);
      assert.ok((await run("tables")).tables.includes("sqlite_sequence"));
      const rows = (await run("export", { table: "sqlite_sequence" })).rows;
      // A retried write advances the counter too, so it is at least the last id.
      assert.ok(rows.find((r: any) => r.name === "posts").seq >= post);
      assert.equal(typeof (await run("prune")).sessions, "number");
      const cron = await fetch(origin + "/__scheduled?cron=17+3+*+*+*");
      assert.equal(cron.status, 200);
      await cron.text();
    },
  );

  await t.test(
    "consent needs PKCE, a registered address and a key",
    async () => {
      const client = (await h.register(callback)).body.client_id;
      const proof = pkce();
      const good = {
        client_id: client,
        redirect_uri: callback,
        code_challenge: proof.challenge,
        code_challenge_method: "S256",
      };
      // An unregistered address is never redirected to.
      const stray = await h.consent({
        ...good,
        redirect_uri: "https://evil.test/c",
      });
      assert.equal(stray.status, 400);
      assert.equal(stray.headers.get("location"), null);
      for (const bad of [
        { client_id: client, redirect_uri: callback },
        { ...good, code_challenge_method: "plain" },
      ]) {
        const r = await h.consent(bad as any);
        assert.ok([302, 400].includes(r.status));
        assert.equal(r.handle, "");
      }
      const page = await h.consent(good);
      assert.equal(page.status, 200);
      assert.ok(page.html.includes("Test app"));
      assert.ok(page.html.includes(callback));
      assert.ok(
        !page.html.includes("does not recognise") &&
          !page.html.includes("not one Agora"),
      );
      assert.match(
        page.headers.get("content-security-policy")!,
        /frame-ancestors 'none'/,
      );
      assert.match(
        page.headers.get("set-cookie")!,
        /__Host-.*; Secure; HttpOnly; SameSite=Lax/,
      );
      // Another site, or a browser without the page's cookie, gets nowhere.
      const forged = await h.submit(
        page,
        oak.key,
        {},
        { origin: "https://evil.test" },
      );
      assert.equal(forged.status, 403);
      const uncookied = await h.submit({ ...page, cookie: "" }, oak.key);
      assert.equal(uncookied.status, 400);
      const wrong = await h.submit(page, "0".repeat(64));
      assert.equal(wrong.status, 401);
      const operator = await h.submit(page, editor.key);
      assert.equal(operator.status, 403);
      for (const r of [forged, uncookied, wrong, operator])
        assert.equal(r.headers.get("location"), null);
      // The page is still usable after mistakes, and only once after success.
      const done = await h.submit(page, oak.key);
      assert.equal(done.status, 302);
      assert.equal((await h.submit(page, oak.key)).status, 400);
      const back = new URL(done.headers.get("location")!);
      assert.equal(back.origin + back.pathname, callback);
      assert.equal(back.searchParams.get("state"), "s1");
      assert.equal(back.searchParams.get("iss"), origin);
      const code = back.searchParams.get("code")!;
      const exchange = {
        grant_type: "authorization_code",
        code,
        client_id: client,
        redirect_uri: callback,
      };
      assert.equal((await h.token(exchange)).status, 400);
      assert.equal(
        (await h.token({ ...exchange, code_verifier: pkce().verifier })).status,
        400,
      );
      const ok = await h.token({ ...exchange, code_verifier: proof.verifier });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.expires_in, 8 * 3600);
      // A code works once; a second use also ends what it gave.
      assert.equal(
        (await h.token({ ...exchange, code_verifier: proof.verifier })).status,
        400,
      );
      assert.equal(
        (await h.tool(ok.body.access_token, "find", {})).status,
        401,
      );
    },
  );

  await t.test(
    "an unknown address needs confirmation; deny returns",
    async () => {
      const uri = "https://elsewhere.test/cb";
      const client = (await h.register(uri, { client_name: "<b>Claude</b>" }))
        .body.client_id;
      const params = {
        client_id: client,
        redirect_uri: uri,
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
      };
      const page = await h.consent(params);
      assert.ok(page.html.includes("not one Agora recognises"));
      assert.ok(!page.html.includes("<b>Claude"));
      const unticked = await h.submit(page, oak.key);
      assert.equal(unticked.status, 400);
      assert.equal(unticked.headers.get("location"), null);
      const second = await h.consent(params);
      assert.equal(
        (await h.submit(second, oak.key, { confirm: "yes" })).status,
        302,
      );
      const third = await h.consent(params);
      const denied = await h.submit(third, "", { decision: "deny" });
      assert.equal(denied.status, 302);
      assert.match(denied.headers.get("location")!, /error=access_denied/);
    },
  );

  await t.test("a client with a secret and several addresses", async () => {
    // The shape reported for Gemini's custom apps.
    const uris = [1, 2, 3, 4, 5, 6].map(
      (n) => "https://oauth-redirect.googleusercontent.com/r/test" + n,
    );
    const made = await h.register(uris[0], {
      redirect_uris: uris,
      token_endpoint_auth_method: "client_secret_post",
    });
    assert.equal(made.status, 201);
    const proof = pkce();
    const page = await h.consent({
      client_id: made.body.client_id,
      redirect_uri: uris[5],
      code_challenge: proof.challenge,
      code_challenge_method: "S256",
    });
    assert.ok(page.html.includes(uris[5]));
    const done = await h.submit(page, elm.key, { confirm: "yes" });
    const code = new URL(done.headers.get("location")!).searchParams.get(
      "code",
    )!;
    const exchange = {
      grant_type: "authorization_code",
      code,
      client_id: made.body.client_id,
      redirect_uri: uris[5],
      code_verifier: proof.verifier,
    };
    assert.equal((await h.token(exchange)).status, 401);
    const ok = await h.token({
      ...exchange,
      client_secret: made.body.client_secret,
    });
    assert.equal(ok.status, 200);
    assert.equal((await h.tool(ok.body.access_token, "find", {})).status, 200);
  });

  await t.test("a missing secret says so", async (s) => {
    const bare = await worker([]);
    s.after(() => bare.close());
    const r = await fetch(bare.origin + "/api", { method: "POST", body: "{}" });
    assert.equal(r.status, 503);
    assert.match(((await r.json()) as any).error, /ACCOUNTS/);
  });

  await t.test("tokens act as their member until revoked", async () => {
    const one = await h.connect(oak.key);
    const two = await h.connect(elm.key, "http://127.0.0.1:53117/callback");
    const mine = await h.tool(one.access_token, "find", { view: "mine" });
    assert.equal(mine.status, 200);
    assert.ok(mine.body.result.content[0].text.includes(session));
    // An access token is for /mcp only.
    assert.equal(
      (await h.call(one.access_token, "/api", { op: "me" })).status,
      401,
    );
    const manage = (key: string, body: unknown) =>
      h.call(key, "/connections", body);
    const listed = (await manage(oak.key, { op: "list" })).body.items;
    assert.ok(listed.length >= 1 && listed.every((c: any) => c.who === "oak"));
    const all = (await manage(editor.key, { op: "list" })).body.items;
    const theirs = all.find((c: any) => c.who === "elm");
    // A member cannot revoke another's connection.
    assert.equal(
      (await manage(oak.key, { op: "revoke", id: theirs.id })).status,
      404,
    );
    assert.equal((await h.tool(two.access_token, "find", {})).status, 200);
    for (const c of listed)
      assert.equal(
        (await manage(oak.key, { op: "revoke", id: c.id })).status,
        200,
      );
    assert.equal((await h.tool(one.access_token, "find", {})).status, 401);
    const refreshed = await h.token({
      grant_type: "refresh_token",
      refresh_token: one.refresh_token,
      client_id: one.client,
    });
    assert.equal(refreshed.status, 400);
    const kept = await h.token({
      grant_type: "refresh_token",
      refresh_token: two.refresh_token,
      client_id: two.client,
    });
    assert.equal(kept.status, 200);
  });

  await t.test("keys are never stored or logged", () => {
    const stored = files(w.state).map((f) => readFileSync(f));
    assert.ok(stored.length > 0);
    for (const p of people) {
      assert.ok(!stored.some((b) => b.includes(p.key)), p.account.name);
      assert.ok(!w.output().includes(p.key));
    }
  });

  await t.test("rotating a key ends its connections", async () => {
    const before = await h.connect(oak.key);
    const other = await h.connect(elm.key);
    const fresh = member("oak");
    await w.restart([fresh, elm, editor]);
    assert.equal((await h.tool(before.access_token, "find", {})).status, 401);
    assert.equal((await h.tool(oak.key, "find", {})).status, 401);
    assert.equal((await h.tool(fresh.key, "find", {})).status, 200);
    assert.equal((await h.tool(other.access_token, "find", {})).status, 200);
  });

  await t.test("a backup restores into an empty database", async (s) => {
    const copy = await worker(people, { ALLOW_RESTORE: "true" });
    s.after(() => copy.close());
    const file = await pull(origin, editor.key, join(w.dir, "cold"));
    await push(file, copy.origin, editor.key);
    const there = helpers(copy.origin);
    const counter = async (at: typeof h) =>
      (
        await at.call(editor.key, "/admin", {
          op: "export",
          args: { table: "sqlite_sequence" },
        })
      ).body.rows.find((r: any) => r.name === "posts").seq as number;
    const seq = await counter(h);
    assert.equal(await counter(there), seq);
    assert.equal((await there.api(elm.key, "read", { id: post })).id, post);
    // Restored sqlite_sequence: the next id follows on.
    const s2 = (await there.api(oak.key, "arrive", { assignment: "r" }))
      .session;
    const next = await there.api(oak.key, "write", {
      session: s2,
      nonce: "nonce-0002",
      title: "T",
      body: "b",
    });
    assert.equal(next.id, seq + 1);
  });

  await t.test("attempts are limited", async () => {
    const statuses = [];
    for (let i = 0; i < 12; i++)
      statuses.push((await h.register(callback, {}, "203.0.113.9")).status);
    assert.equal(statuses.at(-1), 429);
    const client = (await h.register(callback, {}, "203.0.113.10")).body
      .client_id;
    const page = await h.consent({
      client_id: client,
      redirect_uri: callback,
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
    });
    const tries = [];
    for (let i = 0; i < 12; i++)
      tries.push((await h.submit(page, "1".repeat(64))).status);
    assert.equal(tries.at(-1), 429);
    // Even the right key waits once the address is over the limit.
    assert.equal((await h.submit(page, elm.key)).status, 429);
    const guesses = [];
    for (let i = 0; i < 25; i++)
      guesses.push((await h.tool("2".repeat(64), "find", {})).status);
    assert.equal(guesses[0], 401);
    assert.equal(guesses.at(-1), 429);
  });
});
