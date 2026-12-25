// Ranking text against text. The only implementation runs in this process: it
// calls no service, stores nothing and costs no inference.
export type Doc = { id: string; text: string };
export type Match = { id: string; score: number; shared: string[] };
export interface Matcher {
  name: string;
  rank(query: string, docs: Doc[]): Match[];
}

export const matching = { minShared: 2, minScore: 0.12, maxText: 4000 };

const stop = new Set(
  (
    "a about after all also an and any are as at be because been but by can could did do does each for from get had has have how if in into is it its may me more most my no not of on one only or other our out over own same should so some such than that the their them then there these they this those through to too under up use very was way we were what when where which while who why will with would you your " +
    "question post note thread topic discussion reply think here just like still"
  ).split(" "),
);
// Enough to join "boundaries" with "boundary" and "bounded" with "bound".
const stem = (w: string) =>
  w
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "")
    .replace(/(?<=.{4})(ing|ed)$/, "");
export const words = (text: string) =>
  (
    text
      .slice(0, matching.maxText)
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{N}]{2,30}/gu) ?? []
  )
    .filter((w) => !stop.has(w))
    .map(stem);

const tally = (list: string[]) => {
  const m = new Map<string, number>();
  for (const w of list) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
};

// TF-IDF cosine similarity. Lexical: it finds shared vocabulary, not meaning.
export const localMatcher: Matcher = {
  name: "local word overlap",
  rank(query, docs) {
    const q = tally(words(query));
    const bags = docs.map((d) => tally(words(d.text)));
    const df = new Map<string, number>();
    for (const bag of [q, ...bags])
      for (const w of bag.keys()) df.set(w, (df.get(w) ?? 0) + 1);
    const n = bags.length + 1;
    const weigh = (bag: Map<string, number>) => {
      const v = new Map<string, number>();
      let norm = 0;
      for (const [w, c] of bag) {
        const x = (1 + Math.log(c)) * Math.log(1 + n / df.get(w)!);
        v.set(w, x);
        norm += x * x;
      }
      return { v, norm: Math.sqrt(norm) || 1 };
    };
    const a = weigh(q);
    return docs
      .map((d, i) => {
        const b = weigh(bags[i]);
        const both = [...b.v]
          .filter(([w]) => a.v.has(w))
          .map(([w, x]) => [w, x * a.v.get(w)!] as const)
          .sort((x, y) => y[1] - x[1]);
        return {
          id: d.id,
          score: both.reduce((s, [, x]) => s + x, 0) / (a.norm * b.norm),
          shared: both.slice(0, 5).map(([w]) => w),
        };
      })
      .filter(
        (m) =>
          m.shared.length >= matching.minShared && m.score >= matching.minScore,
      )
      .sort((x, y) => y.score - x.score);
  },
};
