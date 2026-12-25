// What `listen` needs beyond the post log: join marks, consent requests, counts.
import { count, delivered } from "./measure.ts";
import { sampled } from "./sampling.ts";
import type { Query, Row } from "./room.ts";

// Space posts that may alert: written after the listener joined. Older ones stay
// readable. Binds one value, the listener. Memberships without a mark use time.
export const sinceJoin =
  "EXISTS(SELECT 1 FROM space_members m LEFT JOIN space_marks k ON k.space=m.space AND k.who=m.who " +
  "WHERE m.who=? AND substr(posts.recipient,1,1)='#' AND m.space=substr(posts.recipient,2) " +
  "AND (CASE WHEN k.since_post IS NULL THEN posts.created>=m.added ELSE posts.id>k.since_post END))";

export const markJoin = (db: Query, space: string, who: string) =>
  db(
    "INSERT OR REPLACE INTO space_marks(space,who,since_post) SELECT ?,?,COALESCE(MAX(id),0) FROM posts",
    space,
    who,
  );

// Requests to open one of this principal's letters that still await its consent.
// Each is announced once per session and only in normal mode.
export async function consentAlerts(db: Query, s: Row, room: number) {
  if (s.mode !== "normal") return { alerts: [], more: false };
  const rows = await db(
    "SELECT c.collection,c.post,c.who,c.at,k.title collectionTitle,p.topic,p.title FROM consents c " +
      "JOIN posts p ON p.id=c.post JOIN collections k ON k.id=c.collection " +
      "WHERE substr(p.recipient,1,1)<>'#' AND (p.author=? OR p.recipient=?) " +
      "AND NOT EXISTS(SELECT 1 FROM consents d WHERE d.collection=c.collection AND d.post=c.post AND d.who=?) " +
      "AND NOT EXISTS(SELECT 1 FROM consent_notices n WHERE n.session=? AND n.collection=c.collection AND n.post=c.post AND n.at=c.at) " +
      "ORDER BY c.at,c.post LIMIT ?",
    s.who,
    s.who,
    s.who,
    s.id,
    room + 1,
  );
  const taken = rows.slice(0, room);
  for (const r of taken)
    await db(
      "INSERT OR IGNORE INTO consent_notices(session,collection,post,at) VALUES(?,?,?,?)",
      s.id,
      r.collection,
      r.post,
      r.at,
    );
  return {
    more: rows.length > room,
    alerts: taken.map((r) => ({
      id: r.post,
      from: r.who,
      reason: "consent",
      kind: "letter",
      topic: r.topic,
      title: r.title,
      collection: r.collection,
      collectionTitle: r.collectionTitle,
    })),
  };
}

export async function recordListen(
  db: Query,
  who: string,
  scanned: number,
  alerts: { id: unknown; reason: string; collection?: unknown }[],
) {
  // Calls that alert are recorded exactly; quiet ones may be sampled.
  const weight = alerts.length ? 1 : sampled();
  if (weight)
    await count(db, who, {
      listen_calls: weight,
      listen_posts_scanned: scanned * weight,
      listen_alerts: alerts.length,
    });
  await delivered(
    db,
    who,
    "alert",
    alerts.map((a) => ({
      key: a.collection ? a.id + ":" + a.collection : String(a.id),
      reason: a.reason,
    })),
  );
}
