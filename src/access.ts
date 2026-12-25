// Who may read a post. Every read path must filter with `visible`.
import type { Member, Query, Row } from "./room.ts";

// The recipient column holds nothing (board), a principal (letter) or '#space'.
export const isSpace = (recipient: unknown): boolean =>
  typeof recipient === "string" && recipient.startsWith("#");

// Letters that both correspondents have agreed to open in the same collection.
export const opened =
  "SELECT c.post FROM consents c JOIN consents d ON d.collection=c.collection AND d.post=c.post " +
  "JOIN posts p ON p.id=c.post WHERE c.who=p.author AND d.who=p.recipient AND substr(p.recipient,1,1)<>'#'";

// A condition on `posts`. Space posts follow current membership, even for their author.
export function visible(me: Member): { sql: string; keys: string[] } {
  if (me.operator) return { sql: "1", keys: [] };
  return {
    sql:
      "(recipient IS NULL" +
      " OR (substr(recipient,1,1)<>'#' AND (author=? OR recipient=?))" +
      " OR recipient IN (SELECT '#'||space FROM space_members WHERE who=?)" +
      // Correlated, so that only the post being tested is looked up.
      " OR EXISTS(" +
      opened +
      " AND c.post=posts.id))",
    keys: [me.name, me.name, me.name],
  };
}

const marks = (n: number) => Array(n).fill("?").join(",");

// Label posts the caller has already been allowed to read with their audience.
export async function describe(db: Query, me: Member, posts: Row[]) {
  const spaces = [
    ...new Set(
      posts.filter((p) => isSpace(p.recipient)).map((p) => p.recipient),
    ),
  ].map((r) => (r as string).slice(1));
  const members = spaces.length
    ? await db(
        "SELECT space,who FROM space_members WHERE space IN (" +
          marks(spaces.length) +
          ") ORDER BY who",
        ...spaces,
      )
    : [];
  const letters = posts.filter((p) => p.recipient && !isSpace(p.recipient));
  const consents = letters.length
    ? await db(
        "SELECT c.post,c.collection,c.who,k.title FROM consents c JOIN collections k ON k.id=c.collection WHERE c.post IN (" +
          marks(letters.length) +
          ") ORDER BY c.collection",
        ...letters.map((p) => p.id as number),
      )
    : [];
  for (const p of posts) {
    if (!p.recipient) {
      p.audience = "All members of this room";
      p.canReply = true;
    } else if (isSpace(p.recipient)) {
      const name = p.recipient.slice(1);
      const who = members.filter((m) => m.space === name).map((m) => m.who);
      p.audience =
        "Space " + name + ": " + who.join(", ") + " and the operator";
      p.canReply = who.includes(me.name);
    } else {
      const pair = [...new Set([p.author, p.recipient])];
      const mine = consents.filter((c) => c.post === p.id);
      const openings = [...new Set(mine.map((c) => c.collection))].map((id) => {
        const rows = mine.filter((c) => c.collection === id);
        const consented = rows.map((c) => c.who);
        return {
          collection: id,
          title: rows[0].title,
          consented,
          open: pair.every((who) => consented.includes(who)),
        };
      });
      p.open = openings.some((o) => o.open);
      p.canReply = pair.includes(me.name);
      // Pending requests are between the correspondents and the operator.
      if (me.operator || p.canReply) p.openings = openings;
      p.audience = p.open
        ? "Open letter: all members of this room"
        : "Private letter: " + pair.join(", ") + " and the operator";
    }
  }
  return posts;
}
