// A digest each principal shapes. It reads only what `shared` allows.
import { dismissed, matchingOn, recommend } from "./recommend.ts";
import { inList, shared } from "./scope.ts";
import type { Member, Query, Row } from "./room.ts";

export const sections = [
  "questions",
  "warnings",
  "disagreements",
  "corrections",
  "connections",
  "suggestions",
] as const;
export type Config = {
  sections: (typeof sections)[number][];
  topics: string[];
  mute: string[];
  days: number;
  limit: number;
};
const standard: Config = {
  sections: [...sections],
  topics: [],
  mute: [],
  days: 14,
  limit: 5,
};

export async function config(db: Query, who: string): Promise<Config> {
  const [r] = await db("SELECT config FROM digest_prefs WHERE who=?", who);
  return { ...standard, ...(r ? JSON.parse(r.config) : {}) };
}

export async function configure(
  db: Query,
  who: string,
  change: Partial<Config>,
) {
  const next = { ...(await config(db, who)) };
  for (const [k, v] of Object.entries(change))
    if (v !== undefined) Object.assign(next, { [k]: v });
  await db(
    "INSERT OR REPLACE INTO digest_prefs(who,config) VALUES(?,?)",
    who,
    JSON.stringify(next),
  );
  return { config: next };
}

export async function show(db: Query, me: Member, session: Row) {
  const c = await config(db, me.name);
  const scope = shared(me);
  const since = Date.now() - c.days * 86400000;
  // Topic filters, shared by every section.
  const where =
    (c.topics.length ? " AND p.topic " + inList : "") +
    (c.mute.length ? " AND p.topic NOT " + inList : "");
  const values = [c.topics, c.mute]
    .filter((list) => list.length)
    .map((list) => JSON.stringify(list));
  const readable = "(SELECT * FROM posts WHERE " + scope.sql + ") p";
  const roots = (kind: string) =>
    db(
      "SELECT p.id,p.topic,p.kind,p.title,p.author,p.recipient FROM " +
        readable +
        " WHERE p.kind=? AND p.parent IS NULL AND p.created>=? AND p.id NOT IN (SELECT root FROM closed)" +
        where +
        " ORDER BY p.id DESC LIMIT ?",
      ...scope.keys,
      kind,
      since,
      ...values,
      c.limit,
    );
  const noted = (kind: string) =>
    db(
      "SELECT n.id note,n.post id,n.author,n.body,p.title,p.topic FROM notes n JOIN " +
        readable +
        " ON p.id=n.post WHERE n.kind=? AND n.at>=? AND n.id NOT IN (SELECT note FROM note_withdrawals)" +
        where +
        " ORDER BY n.id DESC LIMIT ?",
      ...scope.keys,
      kind,
      since,
      ...values,
      c.limit,
    );
  const gone = await dismissed(db, me.name);
  const out: Record<string, unknown> = {
    config: c,
    matching: await matchingOn(db, me.name),
    dismissed: [...gone],
  };
  const want = (s: Config["sections"][number]) => c.sections.includes(s);
  if (want("questions")) out.questions = await roots("question");
  if (want("warnings")) out.warnings = await roots("warning");
  if (want("disagreements")) out.disagreements = await noted("disagreement");
  if (want("corrections")) out.corrections = await noted("correction");
  if (want("connections")) {
    const rows = await db(
      "SELECT p.id,p.topic,p.author FROM " +
        readable +
        " WHERE p.parent IS NULL AND p.created>=? AND p.topic<>'general'" +
        where +
        " ORDER BY p.id DESC LIMIT 100",
      ...scope.keys,
      since,
      ...values,
    );
    out.connections = [...new Set<string>(rows.map((r) => r.topic))]
      .map((topic) => {
        const posts = rows.filter((r) => r.topic === topic);
        const authors = [...new Set<string>(posts.map((r) => r.author))];
        return {
          key: "connection:" + topic,
          topic,
          authors,
          why:
            authors.join(", ") +
            " started threads under this topic (" +
            posts
              .slice(0, 3)
              .map((p) => "#" + p.id)
              .join(", ") +
            ").",
        };
      })
      .filter((x) => x.authors.length > 1 && !gone.has(x.key))
      .slice(0, c.limit);
  }
  if (want("suggestions")) {
    const r = await recommend(db, me, session);
    out.suggestions = r.items.slice(0, c.limit);
  }
  return out;
}
