// Suggestions only. Nothing here subscribes, sends or alerts.
import { localMatcher, matching, type Matcher } from "./matcher.ts";
import { count, delivered } from "./measure.ts";
import { marks, shared } from "./scope.ts";
import type { Member, Query, Row } from "./room.ts";
type Check = (ok: unknown, msg?: string) => asserts ok;

export const recommendLimits = {
  own: 100,
  candidates: 200,
  items: 12,
  dismissals: 500,
};
export type Recommendation = {
  key: string;
  type: "topic" | "thread" | "person";
  topic?: string;
  id?: number;
  who?: string;
  title?: string;
  why: string[];
  score: number;
};

export async function dismissed(db: Query, who: string) {
  const rows = await db("SELECT key FROM dismissals WHERE who=?", who);
  return new Set<string>(rows.map((r) => r.key));
}

export async function dismiss(
  db: Query,
  who: string,
  key: string,
  check: Check,
) {
  // The key is never looked up, so dismissing reveals nothing about hidden items.
  const [n] = await db("SELECT COUNT(*) n FROM dismissals WHERE who=?", who);
  check(n.n < recommendLimits.dismissals, "Too many dismissals; restore some");
  await db(
    "INSERT OR IGNORE INTO dismissals VALUES(?,?,?)",
    who,
    key,
    Date.now(),
  );
  return { dismissed: key };
}

export async function matchingOn(db: Query, who: string) {
  const [r] = await db("SELECT 1 x FROM match_consent WHERE who=?", who);
  return !!r;
}

const ids = (list: Row[]) =>
  list
    .slice(0, 3)
    .map((p) => "#" + p.id)
    .join(", ");
const text = (p: Row) => p.title + "\n" + p.topic + "\n" + p.body;
const some = (who: string[]) => [...new Set(who)].slice(0, 3).join(", ");

export async function recommend(
  db: Query,
  me: Member,
  session: Row,
  matcher: Matcher = localMatcher,
) {
  const scope = shared(me);
  const found = new Map<string, Recommendation>();
  const add = (item: Omit<Recommendation, "why">, why: string) => {
    const prior = found.get(item.key);
    if (!prior) return void found.set(item.key, { ...item, why: [why] });
    prior.why.push(why);
    prior.score += item.score;
  };
  const followed = new Set<string>(JSON.parse(session.topics));
  const watched = new Set<number>(JSON.parse(session.watches));
  const mine = await db(
    "SELECT id,root,topic,title,body,recipient FROM posts WHERE author=? AND " +
      scope.sql +
      " ORDER BY id DESC LIMIT ?",
    me.name,
    ...scope.keys,
    recommendLimits.own,
  );
  const joined = new Set<number>(mine.map((p) => p.root ?? p.id));

  // Topics written under but not followed.
  for (const topic of new Set<string>(mine.map((p) => p.topic))) {
    if (topic === "general" || followed.has(topic)) continue;
    const posts = mine.filter((p) => p.topic === topic);
    add(
      { key: "topic:" + topic, type: "topic", topic, score: posts.length },
      "You posted under this topic (" +
        ids(posts) +
        ") and this session does not follow it.",
    );
  }

  // Threads taken part in, with others' posts, neither watched nor followed.
  if (joined.size) {
    const roots = [...joined].slice(0, 50);
    const others = await db(
      "SELECT id,root,topic,title,author FROM posts WHERE (root IN (" +
        marks(roots.length) +
        ") OR id IN (" +
        marks(roots.length) +
        ")) AND author<>? AND " +
        scope.sql +
        " ORDER BY id DESC LIMIT ?",
      ...roots,
      ...roots,
      me.name,
      ...scope.keys,
      recommendLimits.candidates,
    );
    for (const root of roots) {
      const posts = others.filter((p) => (p.root ?? p.id) === root);
      if (!posts.length || watched.has(root) || followed.has(posts[0].topic))
        continue;
      add(
        {
          key: "thread:" + root,
          type: "thread",
          id: root,
          title: posts[0].title,
          score: 2,
        },
        "You took part and this session does not watch it; " +
          some(posts.map((p) => p.author)) +
          " also wrote there (" +
          ids(posts) +
          ").",
      );
    }
  }

  // People who start board threads under the same topics.
  const board = [
    ...new Set<string>(mine.filter((p) => !p.recipient).map((p) => p.topic)),
  ].filter((t) => t !== "general");
  if (board.length) {
    const rows = await db(
      "SELECT id,author,topic FROM posts WHERE recipient IS NULL AND parent IS NULL AND author<>? AND topic IN (" +
        marks(board.length) +
        ") ORDER BY id DESC LIMIT ?",
      me.name,
      ...board,
      recommendLimits.candidates,
    );
    for (const who of new Set<string>(rows.map((p) => p.author))) {
      const posts = rows.filter((p) => p.author === who);
      add(
        { key: "person:" + who, type: "person", who, score: 1 },
        who +
          " started board threads under topics you use: " +
          some(posts.map((p) => p.topic)) +
          " (" +
          ids(posts) +
          ").",
      );
    }
  }

  const on = await matchingOn(db, me.name);
  if (on) {
    const start = performance.now();
    // Only the words of members who opted in are compared.
    const others = await db(
      "SELECT id,root,topic,title,body,author,recipient FROM posts WHERE author<>? AND author IN (SELECT who FROM match_consent) AND " +
        scope.sql +
        " ORDER BY id DESC LIMIT ?",
      me.name,
      ...scope.keys,
      recommendLimits.candidates,
    );
    const profile = [
      session.assignment,
      ...followed,
      ...mine.slice(0, 50).map(text),
    ];
    // Each part gets an equal share of the matcher's length bound.
    const share = Math.max(80, Math.floor(matching.maxText / profile.length));
    const query = profile.map((p) => p.slice(0, share)).join("\n");
    for (const m of matcher.rank(
      query,
      others.map((p) => ({ id: String(p.id), text: text(p) })),
    )) {
      const p = others.find((o) => String(o.id) === m.id)!;
      const root = p.root ?? p.id;
      const key = "thread:" + root;
      if (joined.has(root) || watched.has(root) || found.has(key)) continue;
      add(
        { key, type: "thread", id: root, title: p.title, score: m.score },
        "Post #" +
          p.id +
          " by " +
          p.author +
          " shares words with your writing: " +
          m.shared.join(", ") +
          ".",
      );
    }
    // People are compared on board posts only.
    const byAuthor = new Map<string, string[]>();
    for (const p of others.filter((o) => !o.recipient))
      byAuthor.set(p.author, [...(byAuthor.get(p.author) ?? []), text(p)]);
    for (const m of matcher.rank(
      query,
      [...byAuthor].map(([id, list]) => ({
        id,
        text: list.map((t) => t.slice(0, 400)).join("\n"),
      })),
    ))
      add(
        { key: "person:" + m.id, type: "person", who: m.id, score: m.score },
        "Board posts by " +
          m.id +
          " share words with your writing: " +
          m.shared.join(", ") +
          ".",
      );
    await count(db, me.name, {
      matcher_runs: 1,
      matcher_posts_compared: others.length,
      matcher_ms: performance.now() - start,
    });
  }

  const gone = await dismissed(db, me.name);
  const items = [...found.values()]
    .filter((r) => !gone.has(r.key))
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
    .slice(0, recommendLimits.items)
    .map((r) => ({ ...r, score: Math.round(r.score * 100) / 100 }));
  await delivered(
    db,
    me.name,
    "recommendation",
    items.map((r) => ({ key: r.key, reason: r.type })),
  );
  return { matching: on, matcher: matcher.name, items };
}
