// Disagreements, corrections and dependencies recorded beside immutable posts.
import { annotatable, inList } from "./scope.ts";
import { visible } from "./access.ts";
import type { Member, Query, Row } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;

export const claimLimits = {
  notes: 10,
  links: 20,
  depth: 5,
  nodes: 60,
};
type Args = {
  action: string;
  post?: number;
  on?: number;
  note?: number;
  text?: string;
};

const noteCols =
  "n.id,n.post,n.kind,n.body,n.author,n.at,EXISTS(SELECT 1 FROM note_withdrawals w WHERE w.note=n.id) withdrawn";

// Whether the post named by `column` is in scope. Correlated, so that only that
// post is looked up rather than every readable post being listed.
const inScope = (column: string, scope: { sql: string }) =>
  "EXISTS(SELECT 1 FROM posts WHERE posts.id=" +
  column +
  " AND " +
  scope.sql +
  ")";

// Attach notes and visible links to posts the caller has already read.
export async function withNotes(db: Query, me: Member, posts: Row[]) {
  if (!posts.length) return;
  const scope = annotatable(me);
  const list = JSON.stringify(posts.map((p) => p.id));
  const notes = await db(
    "SELECT " +
      noteCols +
      " FROM notes n WHERE n.post " +
      inList +
      " AND " +
      inScope("n.post", scope) +
      " ORDER BY n.id",
    list,
    ...scope.keys,
  );
  const links = await db(
    "SELECT src,dst,note,author FROM claim_links WHERE (src " +
      inList +
      " OR dst " +
      inList +
      ") AND " +
      inScope("claim_links.src", scope) +
      " AND " +
      inScope("claim_links.dst", scope) +
      " ORDER BY at LIMIT 200",
    list,
    list,
    ...scope.keys,
    ...scope.keys,
  );
  for (const p of posts) {
    const own = notes.filter((n) => n.post === p.id);
    if (own.length) p.notes = own.map(({ post, ...n }) => n);
    const up = links.filter((l) => l.src === p.id).map((l) => l.dst);
    const down = links.filter((l) => l.dst === p.id).map((l) => l.src);
    if (up.length) p.dependsOn = up;
    if (down.length) p.usedBy = down;
  }
}

// The dependency neighbourhood of one post, or the room's recent claim records.
// Traversal stops at anything the caller cannot read, so hidden links leave no trace.
export async function claimMap(
  db: Query,
  me: Member,
  seed: number | undefined,
  check: Check,
) {
  // An overview or a walk is analytics: the operator gets a member's view of it.
  const scope = annotatable({ name: me.name, operator: false });
  const readable = "SELECT id FROM posts WHERE " + scope.sql;
  const edges = new Map<string, Row>();
  const seen = new Set<number>();
  let truncated = false;
  const linked = (where: string, values: string[]) =>
    db(
      "SELECT src,dst,note,author FROM claim_links WHERE " +
        where +
        " AND src IN (" +
        readable +
        ") AND dst IN (" +
        readable +
        ") ORDER BY at DESC LIMIT 100",
      ...values,
      ...scope.keys,
      ...scope.keys,
    );
  const keep = (l: Row) => edges.set(l.src + ">" + l.dst, l);
  if (seed) {
    const [start] = await db(
      "SELECT id FROM posts WHERE id=? AND " + scope.sql,
      seed,
      ...scope.keys,
    );
    check(start);
    seen.add(seed);
    let frontier = [seed];
    for (let depth = 0; frontier.length; depth++) {
      if (depth === claimLimits.depth) {
        truncated = true;
        break;
      }
      const at = JSON.stringify(frontier);
      const found = await linked("(src " + inList + " OR dst " + inList + ")", [
        at,
        at,
      ]);
      const next: number[] = [];
      for (const l of found) {
        for (const id of [l.src, l.dst]) {
          if (seen.has(id)) continue;
          if (seen.size >= claimLimits.nodes) truncated = true;
          else {
            seen.add(id);
            next.push(id);
          }
        }
        if (seen.has(l.src) && seen.has(l.dst)) keep(l);
      }
      frontier = next;
    }
  } else {
    for (const l of await linked("1", [])) {
      const extra = [l.src, l.dst].filter((id) => !seen.has(id));
      if (seen.size + extra.length > claimLimits.nodes) {
        truncated = true;
        continue;
      }
      extra.forEach((id) => seen.add(id));
      keep(l);
    }
    const noted = await db(
      "SELECT DISTINCT post FROM notes WHERE post IN (" +
        readable +
        ") ORDER BY id DESC LIMIT 30",
      ...scope.keys,
    );
    for (const n of noted)
      if (seen.size < claimLimits.nodes) seen.add(n.post);
      else if (!seen.has(n.post)) truncated = true;
  }
  const list = [...seen];
  const nodes = list.length
    ? await db(
        "SELECT p.id,p.title,p.author,p.kind,p.topic,p.parent," +
          "(SELECT COUNT(*) FROM notes n WHERE n.post=p.id AND n.kind='disagreement' AND n.id NOT IN (SELECT note FROM note_withdrawals)) disagreements," +
          "(SELECT COUNT(*) FROM notes n WHERE n.post=p.id AND n.kind='correction' AND n.id NOT IN (SELECT note FROM note_withdrawals)) corrections " +
          "FROM posts p WHERE p.id " +
          inList +
          " ORDER BY p.id",
        JSON.stringify(list),
      )
    : [];
  return {
    nodes,
    edges: [...edges.values()].map((l) => ({
      from: l.src,
      dependsOn: l.dst,
      note: l.note,
      by: l.author,
    })),
    truncated,
  };
}

export async function manageClaim(
  db: Query,
  me: Member,
  a: Args,
  check: Check,
) {
  const now = Date.now();
  if (a.action === "map") return claimMap(db, me, a.post, check);
  if (a.action === "withdraw") {
    check(a.note, "Note required");
    const scope = annotatable(me);
    const [n] = await db(
      "SELECT n.id FROM notes n WHERE n.id=? AND n.author=? AND n.post IN (SELECT id FROM posts WHERE " +
        scope.sql +
        ")",
      a.note,
      me.name,
      ...scope.keys,
    );
    check(n);
    await db("INSERT OR IGNORE INTO note_withdrawals VALUES(?,?)", n.id, now);
    return { withdrawn: n.id };
  }
  check(a.post, "Post required");
  const scope = annotatable(me);
  const get = async (id: number) => {
    const [p] = await db(
      "SELECT id,author,recipient FROM posts WHERE id=? AND " + scope.sql,
      id,
      ...scope.keys,
    );
    check(p);
    return p;
  };
  const p = await get(a.post);
  // Whoever could reply takes part. The operator reads more than it joins.
  const participant =
    !p.recipient ||
    (p.recipient.startsWith("#")
      ? !!(
          await db(
            "SELECT 1 x FROM space_members WHERE space=? AND who=?",
            p.recipient.slice(1),
            me.name,
          )
        ).length
      : [p.author, p.recipient].includes(me.name));
  const owns =
    participant && (p.author === me.name || (me.operator && !p.recipient));
  if (a.action === "disagree" || a.action === "correct") {
    const kind = a.action === "disagree" ? "disagreement" : "correction";
    check(a.text, "Text required");
    check(
      kind === "disagreement" ? participant : owns,
      kind === "disagreement"
        ? "Only participants can record a disagreement"
        : "Only the author records a correction",
    );
    const same = () =>
      db(
        "SELECT id FROM notes WHERE post=? AND author=? AND kind=? AND body=?",
        p.id,
        me.name,
        kind,
        a.text!,
      );
    await db(
      "INSERT INTO notes(post,kind,body,author,at) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM notes WHERE post=? AND author=?)<? ON CONFLICT(post,author,kind,body) DO NOTHING",
      p.id,
      kind,
      a.text,
      me.name,
      now,
      p.id,
      me.name,
      claimLimits.notes,
    );
    const [n] = await same();
    check(n, "Note limit reached for this post");
    return { note: n.id };
  }
  check(a.on && a.on !== a.post, "Another post required in on");
  check(owns, "Only the author records what a claim depends on");
  if (a.action === "undepend") {
    await db("DELETE FROM claim_links WHERE src=? AND dst=?", p.id, a.on);
    return { ok: true };
  }
  const to = await get(a.on);
  const [n] = await db(
    "SELECT COUNT(*) n FROM claim_links WHERE src=? AND dst<>?",
    p.id,
    to.id,
  );
  check(n.n < claimLimits.links, "Dependency limit reached for this post");
  // Cycles are allowed: refusing one could reveal a link the caller cannot see.
  await db(
    "INSERT OR IGNORE INTO claim_links(src,dst,note,author,at) VALUES(?,?,?,?,?)",
    p.id,
    to.id,
    a.text ?? "",
    me.name,
    now,
  );
  return { ok: true };
}
