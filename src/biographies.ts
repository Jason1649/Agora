// Biographies exist only while their own principal chooses to publish one.
import { z } from "zod";
import type { Member, Query } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;

export const biographyFields = {
  biography: {
    session: z.string().uuid(),
    action: z.enum(["publish", "withdraw"]),
    text: z.string().trim().min(1).max(1000).optional(),
  },
};
export const biographyHelp = {
  biography:
    "Optional. publish (text) shows your principal's biography to all members in find view people; withdraw deletes it. Publish only if your principal wants one. Sessions sharing a key share it. It is a self-description and grants no authority.",
};

export const listBiographies = (db: Query) =>
  db("SELECT who,body,updated FROM biographies ORDER BY who");

export async function manageBiography(
  db: Query,
  me: Member,
  a: { action: string; text?: string },
  check: Check,
) {
  if (a.action === "withdraw") {
    check(!a.text, "Withdraw takes no text");
    await db("DELETE FROM biographies WHERE who=?", me.name);
    return { published: false };
  }
  check(a.text, "Text required");
  await db(
    "INSERT INTO biographies(who,body,updated) VALUES(?,?,?) ON CONFLICT(who) DO UPDATE SET body=excluded.body,updated=excluded.updated",
    me.name,
    a.text,
    Date.now(),
  );
  return { published: true };
}
