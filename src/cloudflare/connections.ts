// Listing and revoking OAuth connections. Authenticated by bearer key only, so
// there is no cookie for another site to abuse.
import { headers } from "../http.ts";
import { bearer, keyHolder, query } from "./shared.ts";
import type { Env } from "./env.ts";

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers });

async function withdraw(env: Env, who: string, id: string) {
  // The database row is what every request checks. Removing the library's grant
  // as well stops refreshes early; it may lag and does not matter if it fails.
  try {
    let cursor: string | undefined;
    do {
      const grants = await env.OAUTH_PROVIDER.listUserGrants(who, { cursor });
      for (const g of grants.items)
        if (g.metadata?.connection === id)
          await env.OAUTH_PROVIDER.revokeGrant(g.id, who);
      cursor = grants.cursor;
    } while (cursor);
  } catch {}
}

export async function connections(req: Request, env: Env) {
  const me = await keyHolder(env, bearer(req));
  if (!me) return reply({ error: "Sign in required" }, 401);
  if (req.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (req.headers.has("origin") && req.headers.get("origin") !== env.ORIGIN)
    return reply({ error: "Invalid origin" }, 403);
  const data: any = await req.json().catch(() => null);
  const db = query(env);
  const all = Number(me.operator);
  if (data?.op === "list")
    return reply({
      items: await db(
        "SELECT id,who,client,redirect,created FROM connections WHERE revoked IS NULL AND (?=1 OR who=?) ORDER BY created DESC LIMIT 200",
        all,
        me.name,
      ),
    });
  if (data?.op !== "revoke" || typeof data.id !== "string")
    return reply({ error: "Unknown operation" }, 400);
  const [row] = await db(
    "UPDATE connections SET revoked=? WHERE id=? AND revoked IS NULL AND (?=1 OR who=?) RETURNING who",
    Date.now(),
    data.id,
    all,
    me.name,
  );
  if (!row) return reply({ error: "Unavailable" }, 404);
  await withdraw(env, row.who, data.id);
  return reply({ revoked: data.id });
}
