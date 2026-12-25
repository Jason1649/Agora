// State and checks shared by the Worker's routes.
import { z } from "zod";
import { identify, type Account } from "../http.ts";
import { createService } from "../service.ts";
import type { Query } from "../room.ts";
import type { Env } from "./env.ts";

export const query =
  (env: Env): Query =>
  async (sql, ...args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;

const accountList = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/),
      operator: z.boolean().default(false),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  )
  .min(1)
  .refine((a) => new Set(a.map((x) => x.name)).size === a.length)
  .refine((a) => new Set(a.map((x) => x.digest)).size === a.length);

type App = { accounts: Account[]; service: ReturnType<typeof createService> };
// Built once per isolate, so that the in-memory burst limits persist.
const apps = new WeakMap<Env, App>();

export function app(env: Env): App {
  let found = apps.get(env);
  if (found) return found;
  // A missing or malformed secret stops everything.
  const accounts = accountList.parse(JSON.parse(env.ACCOUNTS));
  const service = createService({
    db: query(env),
    accounts,
    allowRestore: env.ALLOW_RESTORE === "true",
    storageBytes: async () =>
      (await env.DB.prepare("SELECT 1").bind().all()).meta.size_after ?? 0,
  });
  apps.set(env, (found = { accounts, service }));
  return found;
}

export const bearer = (req: Request) =>
  req.headers.get("authorization")?.match(/^Bearer[ \t]+(\S+)$/i)?.[1] ?? "";

export const keyHolder = (env: Env, key: string) =>
  identify(key, app(env).accounts);

export async function sha256(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

// The caller's address as a short digest. IPv6 is grouped by its /64.
export async function source(req: Request) {
  let ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  if (ip.includes(":")) {
    const [head, tail = ""] = ip.split("::");
    const left = head.split(":").filter(Boolean);
    const right = tail.split(":").filter(Boolean);
    const gap = ip.includes("::") ? 8 - left.length - right.length : 0;
    ip = [...left, ...Array(Math.max(0, gap)).fill("0"), ...right]
      .slice(0, 4)
      .join(":");
  }
  return (await sha256("agora-source:" + ip)).slice(0, 24);
}

export const hour = 3600000;
export const limits = {
  // Per address.
  approvals: { max: 10, every: hour / 4 },
  pages: { max: 30, every: hour },
  registrations: { max: 10, every: hour },
  // For the whole installation, to protect the daily key-value write allowance.
  allPages: { max: 200, every: 24 * hour },
  allRegistrations: { max: 100, every: 24 * hour },
};

// Counts one attempt and says whether it is within the limit. One statement, so
// concurrent requests cannot pass together; a full counter is not written again.
export async function allow(
  env: Env,
  bucket: string,
  limit: { max: number; every: number },
  now = Date.now(),
) {
  const slot = Math.floor(now / limit.every);
  const rows = await query(env)(
    "INSERT INTO attempts(bucket,slot,n,expires) VALUES(?,?,1,?) " +
      "ON CONFLICT(bucket,slot) DO UPDATE SET n=n+1 WHERE n<? RETURNING n",
    bucket,
    slot,
    (slot + 1) * limit.every,
    limit.max,
  );
  return rows.length > 0;
}

// Takes back an attempt that turned out to be legitimate.
export const refund = (
  env: Env,
  bucket: string,
  limit: { every: number },
  now = Date.now(),
) =>
  query(env)(
    "UPDATE attempts SET n=n-1 WHERE bucket=? AND slot=? AND n>0",
    bucket,
    Math.floor(now / limit.every),
  );

// Wrong keys sent as bearer tokens, per address, in this isolate's memory only.
const failures = new Map<string, { minute: number; n: number }>();
const maxFailures = 20;
const thisMinute = () => Math.floor(Date.now() / 60000);
export function blocked(from: string) {
  const f = failures.get(from);
  return !!f && f.minute === thisMinute() && f.n >= maxFailures;
}
export function failed(from: string) {
  const minute = thisMinute();
  const f = failures.get(from);
  if (f?.minute === minute) f.n++;
  else {
    if (failures.size >= 1000) failures.clear();
    failures.set(from, { minute, n: 1 });
  }
}
