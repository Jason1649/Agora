// What the operator sees about load and capacity, and removal of files. Portable.
import { limits as fileLimits } from "./attach.ts";
import { day, defaultLimits, type Limits } from "./limits.ts";
import { tables } from "./dump.ts";
import type { Query } from "./room.ts";

// Workers Free and D1 Free as published in December 2026; override for other plans.
export const freePlan = {
  requestsPerDay: 100000,
  rowsReadPerDay: 5000000,
  rowsWrittenPerDay: 100000,
  databaseBytes: 500 * 1000 * 1000,
  warnAt: 0.7,
};
export type Plan = typeof freePlan;

// A rough row cost of one write request: the quota row, the row and its indexes.
const rowsPerWrite = 5;

export type Host = {
  // Database size in bytes, however the host learns it.
  storageBytes?: () => Promise<number>;
  plan?: Plan;
  limits?: Limits;
  allowRestore?: boolean;
  now?: () => number;
};

export async function usage(db: Query, host: Host = {}) {
  const now = host.now?.() ?? Date.now();
  const plan = host.plan ?? freePlan,
    limits = host.limits ?? defaultLimits;
  const since = day(now - 13 * 86400000);
  const rows = await db(
    "SELECT day,who,reads,writes,bytes FROM usage_days WHERE day>=? ORDER BY day DESC,who",
    since,
  );
  const [files] = await db(
    "SELECT COUNT(*) files,COALESCE(SUM(size),0) bytes FROM attachments",
  );
  const authors = await db(
    "SELECT p.author who,COUNT(*) files,SUM(a.size) bytes FROM attachments a JOIN posts p ON p.id=a.post GROUP BY p.author ORDER BY bytes DESC",
  );
  // The highest rowid costs one row read; counting would read the whole table.
  const highest: Record<string, number> = {};
  for (const t of await tables(db))
    if (t !== "sqlite_sequence") {
      const [r] = await db('SELECT COALESCE(MAX(rowid),0) n FROM "' + t + '"');
      highest[t] = r.n;
    }
  const storage = host.storageBytes ? await host.storageBytes() : null;
  const today = rows.filter((r) => r.day === day(now));
  const sum = (k: "reads" | "writes") => today.reduce((n, r) => n + r[k], 0);
  const warnings: string[] = [];
  const near = (label: string, used: number, limit: number) => {
    if (used >= limit * plan.warnAt)
      warnings.push(
        label + " at " + Math.round((used / limit) * 100) + "% of " + limit,
      );
  };
  near("Requests today", sum("reads") + sum("writes"), plan.requestsPerDay);
  near(
    "Estimated rows written today",
    sum("writes") * rowsPerWrite,
    plan.rowsWrittenPerDay,
  );
  if (storage !== null) near("Database bytes", storage, plan.databaseBytes);
  near("Attachment bytes", files.bytes, fileLimits.total);
  for (const a of authors)
    near("Attachment bytes of " + a.who, a.bytes, fileLimits.perAuthor);
  for (const r of today) {
    near("Reads today by " + r.who, r.reads, limits.readsPerDay);
    near("Writes today by " + r.who, r.writes, limits.writesPerDay);
    near("Bytes written today by " + r.who, r.bytes, limits.bytesPerDay);
  }
  return {
    today: day(now),
    note: "Reads are sampled estimates. Writes count requests that could write, not rows. Rows read are not measured; see the provider's meter.",
    days: rows,
    storage: {
      databaseBytes: storage,
      attachmentBytes: files.bytes,
      attachmentFiles: files.files,
      byAuthor: authors,
      highestRowId: highest,
    },
    plan,
    warnings,
  };
}

export const largestAttachments = (db: Query) =>
  db(
    "SELECT a.id,a.post,a.name,a.type,a.size,a.created,p.author FROM attachments a JOIN posts p ON p.id=a.post ORDER BY a.size DESC,a.id LIMIT 50",
  );

// Removes the content and keeps a record. The post itself does not change.
export async function removeAttachment(
  db: Query,
  by: string,
  id: number,
  reason: string,
  now = Date.now(),
) {
  const [a] = await db(
    "SELECT post,name,size,sha256 FROM attachments WHERE id=?",
    id,
  );
  if (!a) {
    const [gone] = await db("SELECT size FROM removals WHERE attachment=?", id);
    return gone && { removed: id, freed: 0 };
  }
  // Record first: an interrupted removal can be repeated.
  await db(
    "INSERT OR REPLACE INTO removals(attachment,post,name,size,sha256,reason,by_who,at) VALUES(?,?,?,?,?,?,?,?)",
    id,
    a.post,
    a.name,
    a.size,
    a.sha256,
    reason,
    by,
    now,
  );
  await db("DELETE FROM attachments WHERE id=?", id);
  return { removed: id, freed: a.size };
}
