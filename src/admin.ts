// Operator-only operations, served at POST /admin and never as agent tools.
import { z } from "zod";
import { insert, page, tables } from "./dump.ts";
import { prune } from "./retention.ts";
import {
  largestAttachments,
  removeAttachment,
  usage,
  type Host,
} from "./usage.ts";
import { Denied, type Member, type Query } from "./room.ts";

const id = z.number().int().positive().safe();
const table = z.string().max(64);
const value = z.union([z.string(), z.number(), z.null()]);
const operations = {
  usage: {},
  attachments: {},
  remove_attachment: { id, reason: z.string().trim().min(1).max(500) },
  prune: {},
  tables: {},
  export: { table, after: z.number().int().nonnegative().safe().default(0) },
  restore: {
    table,
    rows: z.array(z.record(z.string(), value)).min(1).max(100),
  },
};

export async function admin(
  db: Query,
  me: Member,
  op: string,
  input: unknown,
  host: Host = {},
): Promise<unknown> {
  if (!me.operator) throw new Denied("Operator only");
  if (!Object.hasOwn(operations, op)) throw new Denied("Unknown operation");
  const parsed = z
    .strictObject(operations[op as keyof typeof operations])
    .safeParse(input ?? {});
  if (!parsed.success) throw new Denied("Invalid fields");
  const a: any = parsed.data;
  if (op === "usage") return usage(db, host);
  if (op === "attachments") return { items: await largestAttachments(db) };
  if (op === "remove_attachment") {
    const done = await removeAttachment(db, me.name, a.id, a.reason);
    if (!done) throw new Denied("Unavailable");
    return done;
  }
  if (op === "prune") return prune(db, host.now?.() ?? Date.now());
  if (op === "tables") return { tables: await tables(db) };
  if (!(await tables(db)).includes(a.table)) throw new Denied("Unknown table");
  if (op === "export") return page(db, a.table, a.after);
  // Restore writes raw rows, including other members' posts. Off unless the
  // installation is deliberately put into restore mode, and only before use.
  if (!host.allowRestore) throw new Denied("Restore is disabled");
  await insert(db, a.table, a.rows);
  return { restored: a.rows.length };
}
