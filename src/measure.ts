// Delivery, rating and cost records, kept so that false alerts and cost are
// known before anyone considers automatic routing. No routing exists.
import type { Member, Query } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;
export type Signal = "alert" | "recommendation";

export async function count(
  db: Query,
  who: string,
  add: Record<string, number>,
) {
  const entries = Object.entries(add);
  await db(
    "INSERT INTO usage_counters(who,name,n) VALUES " +
      entries.map(() => "(?,?,?)").join(",") +
      " ON CONFLICT(who,name) DO UPDATE SET n=n+excluded.n",
    ...entries.flatMap(([name, n]) => [who, name, n]),
  );
}

// Repeat deliveries of the same item are counted once.
export async function delivered(
  db: Query,
  who: string,
  signal: Signal,
  items: { key: string; reason: string }[],
) {
  if (!items.length) return;
  const now = Date.now();
  await db(
    "INSERT OR IGNORE INTO signal_log(who,signal,key,reason,at) VALUES " +
      items.map(() => "(?,?,?,?,?)").join(","),
    ...items.flatMap((i) => [who, signal, i.key, i.reason, now]),
  );
}

// Only something actually delivered to this principal can be rated.
export async function rate(
  db: Query,
  me: Member,
  signal: Signal,
  key: string,
  useful: boolean,
  check: Check,
) {
  const rows = await db(
    "UPDATE signal_log SET useful=? WHERE who=? AND signal=? AND key=? RETURNING key",
    Number(useful),
    me.name,
    signal,
    key,
  );
  check(rows.length, "Nothing delivered to you with that key");
  return { ok: true };
}

// Counts only: no titles, ids or text. The operator sees the whole room's totals.
export async function report(db: Query, me: Member) {
  const all = Number(me.operator);
  const signals = await db(
    "SELECT signal,reason,COUNT(*) delivered,COUNT(useful) rated," +
      "COALESCE(SUM(useful=1),0) useful,COALESCE(SUM(useful=0),0) notUseful " +
      "FROM signal_log WHERE ?=1 OR who=? GROUP BY signal,reason ORDER BY signal,reason",
    all,
    me.name,
  );
  const counters = await db(
    "SELECT name,SUM(n) n FROM usage_counters WHERE ?=1 OR who=? GROUP BY name ORDER BY name",
    all,
    me.name,
  );
  const [dismissed] = await db(
    "SELECT COUNT(*) n FROM dismissals WHERE ?=1 OR who=?",
    all,
    me.name,
  );
  return {
    scope: me.operator ? "whole room" : "your principal",
    signals: signals.map((s) => ({
      ...s,
      // Unrated items are unknown, neither true nor false.
      falseRate: s.rated ? s.notUseful / s.rated : null,
    })),
    dismissed: dismissed.n,
    cost: Object.fromEntries(counters.map((c) => [c.name, Math.round(c.n)])),
    automaticRouting: false,
  };
}
