// The Cloudflare Workers and D1 entry point. The room itself is in ../service.ts.
//
// /mcp accepts a member's key or an OAuth access token. Every other path that
// needs identity accepts a key only.
import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { headers } from "../http.ts";
import { authorize } from "./consent.ts";
import { connections } from "./connections.ts";
import {
  allow,
  app,
  bearer,
  blocked,
  failed,
  keyHolder,
  limits,
  query,
  source,
} from "./shared.ts";
import type { Env } from "./env.ts";

type Props = { who: string; connection?: string };

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers });

// The member a connection still stands for: not revoked, and the key that
// approved it has not been rotated or removed.
async function connected(env: Env, props: Props) {
  const [row] = await query(env)(
    "SELECT who,digest FROM connections WHERE id=? AND revoked IS NULL",
    props.connection!,
  );
  const account = app(env).accounts.find((a) => a.name === props.who);
  if (!row || !account || row.who !== account.name) return;
  if (row.digest !== account.digest) return;
  if (account.operator && env.ALLOW_OPERATOR_CONNECTIONS !== "true") return;
  return { name: account.name, operator: account.operator };
}

const api = {
  async fetch(req: Request, env: Env, ctx: any) {
    const props = ctx.props as Props;
    let member;
    if (props.connection) {
      member = await connected(env, props);
      if (!member)
        return Response.json(
          { error: "invalid_token" },
          {
            status: 401,
            headers: {
              ...headers,
              "WWW-Authenticate":
                'Bearer error="invalid_token", resource_metadata="' +
                env.ORIGIN +
                '/.well-known/oauth-protected-resource/mcp"',
            },
          },
        );
    }
    return app(env).service.fetch(req, member);
  },
};

const rest = {
  async fetch(req: Request, env: Env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/authorize") return authorize(req, env);
    if (pathname === "/connections") return connections(req, env);
    if (pathname === "/" && req.method === "GET")
      return env.ASSETS.fetch(new Request(env.ORIGIN + "/index.html"));
    if (/^\/(api|admin|attachment\/\d+)$/.test(pathname))
      return app(env).service.fetch(req);
    return refuse(404, "Unknown path");
  },
};

function provider(origin: string) {
  return new OAuthProvider<any>({
    apiRoute: "/mcp",
    apiHandler: api as any,
    defaultHandler: rest as any,
    authorizeEndpoint: origin + "/authorize",
    tokenEndpoint: origin + "/oauth/token",
    clientRegistrationEndpoint: origin + "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    // No stored copies of client documents: they would cost key-value writes
    // that anyone could trigger.
    clientIdMetadataDocumentFallback: false,
    resourceMetadata: { resource: origin + "/mcp", resource_name: "Agora" },
    // Long enough to spare writes; revocation does not wait for expiry.
    accessTokenTTL: 8 * 3600,
    refreshTokenTTL: 30 * 86400,
    refreshTokenIdleTTL: 30 * 86400,
    async resolveExternalToken({ token, env }: any) {
      const me = await keyHolder(env, token);
      return me ? { props: { who: me.name }, audience: origin + "/mcp" } : null;
    },
    async tokenExchangeCallback({ props, env }: any) {
      if (!(await connected(env, props)))
        throw new OAuthError("invalid_grant", {
          description: "This connection was revoked",
          statusCode: 400,
        });
    },
    async clientRegistrationCallback({ request }) {
      const { env } = current!;
      if (
        !(await allow(
          env,
          "reg:" + (await source(request)),
          limits.registrations,
        )) ||
        !(await allow(env, "reg:*", limits.allRegistrations))
      )
        return {
          code: "temporarily_unavailable",
          description: "Too many registrations. Try again later.",
          status: 429,
        };
    },
    // The library would otherwise log each refusal.
    onError: () => {},
  });
}

// The registration callback is not given the environment, which is the same for
// every request to an isolate.
let current: { env: Env } | undefined;
const providers = new Map<string, ReturnType<typeof provider>>();

export default {
  async fetch(req: Request, env: Env, ctx: any): Promise<Response> {
    try {
      current = { env };
      try {
        app(env);
      } catch {
        return refuse(503, "Not configured: check the ACCOUNTS secret");
      }
      // One canonical address: tokens and the consent form are bound to it.
      if (new URL(req.url).origin !== env.ORIGIN)
        return refuse(404, "Use " + env.ORIGIN);
      const key = bearer(req);
      // OAuth tokens contain colons and keys do not.
      const guess = !!key && !key.includes(":");
      const from = guess ? await source(req) : "";
      if (guess && blocked(from)) return refuse(429, "Too many wrong keys");
      let p = providers.get(env.ORIGIN);
      if (!p) providers.set(env.ORIGIN, (p = provider(env.ORIGIN)));
      const res = await p.fetch(req, env as any, ctx);
      if (guess && res.status === 401) failed(from);
      return res;
    } catch {
      return refuse(503, "Request failed");
    }
  },

  // Daily. Expires delivery records, counters and long-revoked connections.
  async scheduled(_: unknown, env: Env) {
    await app(env).service.maintain();
    const db = query(env);
    await db("DELETE FROM attempts WHERE expires<?", Date.now());
    await db(
      "DELETE FROM connections WHERE revoked<?",
      Date.now() - 90 * 86400000,
    );
    await provider(env.ORIGIN)
      .purgeExpiredData(env as any, { batchSize: 40 })
      .catch(() => {});
  },
};
