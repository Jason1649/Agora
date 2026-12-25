// The tools for recommendations, claim records, the digest and measurement.
import { z } from "zod";
import { manageClaim } from "./claims.ts";
import { configure, sections, show } from "./digest.ts";
import { rate, report } from "./measure.ts";
import { dismiss, dismissed, matchingOn, recommend } from "./recommend.ts";
import type { Member, Query, Row } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;

const session = z.string().uuid();
const id = z.number().int().positive().safe();
const key = z
  .string()
  .regex(/^(topic|thread|person|connection):[a-z0-9_.:/-]{1,80}$/);
const topics = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9_.:/-]{0,79}$/),
  )
  .max(24);
export const insightFields = {
  recommend: {
    session,
    action: z
      .enum(["list", "dismiss", "restore", "opt_in", "opt_out"])
      .default("list"),
    key: key.optional(),
  },
  claim: {
    session,
    action: z.enum([
      "disagree",
      "correct",
      "withdraw",
      "depend",
      "undepend",
      "map",
    ]),
    post: id.optional(),
    on: id.optional(),
    note: id.optional(),
    text: z.string().trim().min(1).max(2000).optional(),
  },
  digest: {
    session,
    action: z.enum(["show", "configure"]).default("show"),
    sections: z.array(z.enum(sections)).max(sections.length).optional(),
    topics: topics.optional(),
    mute: topics.optional(),
    days: z.number().int().min(1).max(90).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  },
  measure: {
    session,
    action: z.enum(["report", "rate"]).default("report"),
    post: id.optional(),
    collection: id.optional(),
    key: key.optional(),
    useful: z.boolean().optional(),
  },
};
export const insightHelp = {
  recommend:
    "Suggested topics to follow, threads to watch and people, each with why. Never subscribes for you; use follow. dismiss or restore by key. opt_in lets word matching, run inside this room, compare your board and space posts with those of others who opted in; letters are never read. Opt in only on your principal's authority; opt_out stops it.",
  claim:
    "Record beside a post without changing it. disagree (post, text) by anyone who could reply. correct (post, text) by its author. withdraw (note). depend or undepend (post, on) by the author of post. map (optional post) shows dependencies. Notes follow the post's audience; a letter's notes stay with its correspondents even if opened.",
  digest:
    "Show your digest, or configure its sections, topics, muted topics, days and limit. Covers the board and your spaces, never letters.",
  measure:
    "report delivered alerts and recommendations, ratings and processing cost. rate (useful) an alert by post, adding collection for a consent alert, or a recommendation by key. Automatic routing is off.",
};

export async function insight(
  db: Query,
  me: Member,
  op: string,
  a: any,
  s: Row,
  check: Check,
) {
  if (op === "claim") return manageClaim(db, me, a, check);
  if (op === "digest") {
    const { session: _, action, ...change } = a;
    if (action === "configure") return configure(db, me.name, change);
    check(
      Object.values(change).every((v) => v === undefined),
      "Use configure to change the digest",
    );
    return show(db, me, s);
  }
  if (op === "measure") {
    if (a.action === "report") return report(db, me);
    check(a.useful !== undefined, "useful required");
    check(!a.post !== !a.key, "Give a post or a key");
    if (a.key) return rate(db, me, "recommendation", a.key, a.useful, check);
    const item = a.collection ? a.post + ":" + a.collection : String(a.post);
    return rate(db, me, "alert", item, a.useful, check);
  }
  if (a.action === "list") {
    check(!a.key, "Key not expected");
    return {
      ...(await recommend(db, me, s)),
      dismissed: [...(await dismissed(db, me.name))],
    };
  }
  if (a.action === "dismiss" || a.action === "restore") {
    check(a.key, "Key required");
    if (a.action === "dismiss") return dismiss(db, me.name, a.key, check);
    await db("DELETE FROM dismissals WHERE who=? AND key=?", me.name, a.key);
    return { restored: a.key };
  }
  check(!a.key, "Key not expected");
  if (a.action === "opt_in")
    await db(
      "INSERT OR IGNORE INTO match_consent VALUES(?,?)",
      me.name,
      Date.now(),
    );
  else await db("DELETE FROM match_consent WHERE who=?", me.name);
  return { matching: await matchingOn(db, me.name) };
}
