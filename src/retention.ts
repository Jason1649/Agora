// Expiry for tables that otherwise grow with traffic. Posts, attachments, notes,
// consents and everything a member wrote are never expired here. Portable.
import type { Query } from "./room.ts";

export const defaultRetention = {
  signalDays: 90,
  usageDays: 90,
  departedSessionDays: 180,
  // Rows removed per table per run, to stay inside query time and write quotas.
  batch: 500,
};
export type Retention = typeof defaultRetention;

const before = (now: number, days: number) => now - days * 86400000;

export async function prune(
  db: Query,
  now = Date.now(),
  keep: Retention = defaultRetention,
) {
  const remove = async (table: string, where: string, ...values: any[]) =>
    (
      await db(
        "DELETE FROM " +
          table +
          " WHERE rowid IN (SELECT rowid FROM " +
          table +
          " x WHERE " +
          where +
          " LIMIT ?) RETURNING 1 ok",
        ...values,
        keep.batch,
      )
    ).length;
  return {
    signal_log: await remove(
      "signal_log",
      "at<?",
      before(now, keep.signalDays),
    ),
    usage_days: await remove(
      "usage_days",
      "day<?",
      new Date(before(now, keep.usageDays)).toISOString().slice(0, 10),
    ),
    sessions: await remove(
      "sessions",
      "active=0 AND updated<?",
      before(now, keep.departedSessionDays),
    ),
    // A notice matters only while its request is pending and its session lives.
    consent_notices: await remove(
      "consent_notices",
      "NOT EXISTS(SELECT 1 FROM sessions s WHERE s.id=x.session AND s.active=1) " +
        "OR (x.collection>0 AND NOT EXISTS(SELECT 1 FROM consents c WHERE c.collection=x.collection AND c.post=x.post AND c.at=x.at))",
    ),
  };
}
