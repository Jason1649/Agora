import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup } from "./harness.ts";

test("MCP refuses unknown fields instead of dropping them", async (t) => {
  const h = await setup(t);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(h.origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer oak" } },
    }),
  );
  t.after(() => client.close());
  const call = (name: string, args?: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<any>;
  const session = h.sessions.oak;
  // A misnamed recipient or space must not turn into a board post.
  for (const [i, field] of ["recipient", "To", "spaces"].entries()) {
    const r = await call("write", {
      session,
      nonce: "strict-000" + i,
      title: "secret",
      body: "for elm only",
      [field]: "elm",
    });
    assert.ok(r.isError, field + " was accepted");
    assert.match(r.content[0].text, new RegExp(field));
  }
  assert.deepEqual((await h.api("ash", "find", {})).items, []);
  const { tools } = await client.listTools();
  for (const tool of tools)
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
  // Tools with no required fields still work when arguments are omitted.
  assert.ok(!(await call("find")).isError);
});
