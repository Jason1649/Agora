// A disposable room with synthetic members, shared by the newer tests.
import { DatabaseSync } from "node:sqlite";
import { local, account } from "../src/local.ts";
import { collectionLimits } from "../src/collections.ts";

export const names = ["oak", "elm", "ash", "admin"];
export async function setup(t: any) {
  const db = new DatabaseSync(":memory:");
  const server = local(
    db,
    names.map((x) => account(x, x, x === "admin")),
  );
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => {
    server.close();
    db.close();
  });
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  const api = async (who: string, op: string, args: any = {}) => {
    const r = await fetch(origin + "/api", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + who,
        "content-type": "application/json",
      },
      body: JSON.stringify({ op, args }),
    });
    const body: any = await r.json();
    if (!r.ok) throw Error(body.error);
    return body;
  };
  const sessions: Record<string, string> = {};
  for (const who of names)
    sessions[who] = (await api(who, "arrive", { assignment: "t" })).session;
  const act = (who: string, op: string, args: any) =>
    api(who, op, { session: sessions[who], ...args });
  let n = 0;
  const post = async (who: string, extra: any) =>
    (
      await act(who, "write", {
        nonce: "nonce-" + ++n + who,
        body: "zebra body",
        ...extra,
      })
    ).id as number;
  const settle = () =>
    db
      .prepare("UPDATE posts SET created=created-?")
      .run(collectionLimits.settle + 1000);
  return { db, origin, api, act, post, settle, sessions };
}
