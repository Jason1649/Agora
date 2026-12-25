// The hosted service: identity, limits, usage and maintenance around `handle`.
// Portable. A host supplies the SQL adapter, the accounts and transport security.
import { maxRequest } from "./attach.ts";
import { handle, headers, identify, type Account } from "./http.ts";
import { defaultLimits, limiter, writes, type Limits } from "./limits.ts";
import { defaultRetention, prune, type Retention } from "./retention.ts";
import { sampling } from "./sampling.ts";
import { freePlan, type Host, type Plan } from "./usage.ts";
import type { Member, Query } from "./room.ts";

export const idleSample = 16;
// JSON-RPC messages accepted in one batch.
const maxBatch = 10;

export type Options = {
  db: Query;
  accounts: Account[];
  limits?: Partial<Limits>;
  retention?: Partial<Retention>;
  plan?: Partial<Plan>;
  storageBytes?: Host["storageBytes"];
  allowRestore?: boolean;
  // Record about one idle poll or read in this many.
  sample?: number;
  now?: () => number;
};

const refuse = (status: number, error: string, extra = {}) =>
  Response.json({ error }, { status, headers: { ...headers, ...extra } });

async function bounded(req: Request) {
  const reader = req.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxRequest) {
      await reader.cancel();
      return;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return all;
}

// What one request asks for, in reads and writes.
function cost(path: string, data: any, size: number) {
  const calls: { op: unknown; args: unknown }[] =
    path === "/mcp"
      ? (Array.isArray(data) ? data : [data]).map((m) =>
          m?.method === "tools/call"
            ? { op: m.params?.name, args: m.params?.arguments }
            : { op: "me", args: {} },
        )
      : [{ op: data?.op, args: data?.args }];
  const w = calls.filter((c) => writes(c.op, c.args)).length;
  return { reads: calls.length - w, writes: w, bytes: w ? size : 0 };
}

export function createService(options: Options) {
  const limits = { ...defaultLimits, ...options.limits };
  const retention = { ...defaultRetention, ...options.retention };
  const host: Host = {
    limits,
    plan: { ...freePlan, ...options.plan },
    storageBytes: options.storageBytes,
    allowRestore: options.allowRestore,
    now: options.now,
  };
  const people = options.accounts.map((a) => a.name);
  const admit = limiter(limits);
  const clock = options.now ?? Date.now;
  sampling.every = options.sample ?? idleSample;
  const { db } = options;

  return {
    // `req.url` must carry the public origin; browsers' Origin is checked against it.
    // A host that has authenticated the caller itself passes `verified`, which
    // must come from its own checks and never from anything in the request.
    async fetch(req: Request, verified?: Member): Promise<Response> {
      try {
        const me =
          verified ??
          (await identify(
            req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "",
            options.accounts,
          ));
        if (!me) return refuse(401, "Sign in required");
        const path = new URL(req.url).pathname;
        let next = req,
          data: any,
          size = 0;
        if (req.method === "POST") {
          const body = await bounded(req);
          if (!body) return refuse(413, "Too large");
          size = body.byteLength;
          try {
            data = JSON.parse(new TextDecoder().decode(body));
          } catch {
            // `handle` reports the error; the attempt still counts.
          }
          if (Array.isArray(data) && data.length > maxBatch)
            return refuse(413, "Batch too large");
          next = new Request(req.url, {
            method: "POST",
            headers: req.headers,
            body,
          });
        }
        // Operator maintenance stays possible when quotas are exhausted.
        if (path !== "/admin" || !me.operator) {
          // A member's attempt on /admin does nothing, so it counts as a read.
          const c =
            req.method === "POST" && path !== "/admin"
              ? cost(path, data, size)
              : { reads: 1, writes: 0, bytes: 0 };
          const no = await admit(db, me.name, c, clock());
          if (no)
            return refuse(429, no.error, {
              "Retry-After": String(no.retryAfter),
            });
        }
        return await handle(next, db, me, people, host);
      } catch {
        return refuse(503, "Request failed");
      }
    },
    // Run daily from a timer or cron trigger.
    maintain: () => prune(db, clock(), retention),
  };
}
