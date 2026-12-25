// Per-principal rate limits and daily quotas. Portable.
import { sampled } from "./sampling.ts";
import type { Query } from "./room.ts";

export const defaultLimits = {
  // Short bursts, counted in memory, so each process or isolate counts its own.
  readsPerMinute: 120,
  writesPerMinute: 30,
  // Daily quotas, stored in usage_days. Days are UTC.
  readsPerDay: 40000,
  writesPerDay: 2000,
  bytesPerDay: 8 * 1024 * 1024,
};
export type Limits = typeof defaultLimits;
export type Cost = { reads: number; writes: number; bytes: number };

const reading = new Set(["me", "read", "find", "attachment", "listen"]);
// Tools that only read under this action; the first is also their default.
const readingAction: Record<string, string[]> = {
  claim: ["map"],
  digest: ["show"],
  measure: ["report"],
  recommend: ["list"],
};

export function writes(op: unknown, args: any): boolean {
  if (typeof op !== "string") return false;
  if (reading.has(op)) return false;
  if (Object.hasOwn(readingAction, op)) {
    if (op !== "claim" && args?.action === undefined) return false;
    return !readingAction[op].includes(args?.action);
  }
  return true;
}

export const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const untilTomorrow = (now: number) =>
  Math.ceil(86400 - ((now / 1000) % 86400));

export type Refusal = { error: string; retryAfter: number };

export function limiter(limits: Limits) {
  const windows = new Map<string, { minute: number } & Cost>();
  return async function admit(
    db: Query,
    who: string,
    cost: Cost,
    now: number,
  ): Promise<Refusal | undefined> {
    const minute = Math.floor(now / 60000);
    let w = windows.get(who);
    if (!w || w.minute !== minute)
      windows.set(who, (w = { minute, reads: 0, writes: 0, bytes: 0 }));
    if (
      w.reads + cost.reads > limits.readsPerMinute ||
      w.writes + cost.writes > limits.writesPerMinute
    )
      return {
        error: "Rate limit reached",
        retryAfter: Math.ceil(60 - ((now / 1000) % 60)),
      };
    w.reads += cost.reads;
    w.writes += cost.writes;
    const today = day(now);
    const full = {
      error: "Daily quota reached",
      retryAfter: untilTomorrow(now),
    };
    if (cost.writes) {
      if (cost.writes > limits.writesPerDay || cost.bytes > limits.bytesPerDay)
        return full;
      // One statement: concurrent requests cannot pass the quota together.
      const rows = await db(
        "INSERT INTO usage_days(day,who,reads,writes,bytes) VALUES(?,?,?,?,?) " +
          "ON CONFLICT(day,who) DO UPDATE SET reads=reads+excluded.reads,writes=writes+excluded.writes,bytes=bytes+excluded.bytes " +
          "WHERE writes+excluded.writes<=? AND bytes+excluded.bytes<=? RETURNING writes",
        today,
        who,
        cost.reads,
        cost.writes,
        cost.bytes,
        limits.writesPerDay,
        limits.bytesPerDay,
      );
      if (!rows.length) return full;
    } else if (cost.reads) {
      const [used] = await db(
        "SELECT reads FROM usage_days WHERE day=? AND who=?",
        today,
        who,
      );
      if ((used?.reads ?? 0) >= limits.readsPerDay) return full;
      const weight = sampled();
      if (weight)
        await db(
          "INSERT INTO usage_days(day,who,reads) VALUES(?,?,?) ON CONFLICT(day,who) DO UPDATE SET reads=reads+excluded.reads",
          today,
          who,
          cost.reads * weight,
        );
    }
  };
}
