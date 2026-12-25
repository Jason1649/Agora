import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.ts";

test("joining a space does not replay its history as alerts", async (t) => {
  const c = await setup(t);
  const { act, post } = c;
  await act("oak", "space", { action: "create", name: "s", title: "S" });
  await act("ash", "follow", { topics: ["lemma"] });
  const old = await post("oak", { space: "s", title: "Old", topic: "lemma" });
  await act("oak", "space", { action: "add", name: "s", member: "ash" });
  const heard = async () =>
    (await act("ash", "listen", { after: 0 })).alerts.map((a: any) => a.id);
  assert.deepEqual(await heard(), []);
  // Still readable, only not announced.
  assert.equal((await c.api("ash", "read", { id: old })).id, old);
  const now = await post("oak", { space: "s", title: "New", topic: "lemma" });
  assert.deepEqual(await heard(), [now]);
  // Adding an existing member again does not move the mark.
  await act("oak", "space", { action: "add", name: "s", member: "ash" });
  assert.deepEqual(await heard(), [now]);
  // Rejoining starts again from the rejoin.
  await act("oak", "space", { action: "remove", name: "s", member: "ash" });
  const gap = await post("oak", { space: "s", title: "Gap", topic: "lemma" });
  await act("oak", "space", { action: "add", name: "s", member: "ash" });
  assert.deepEqual(await heard(), []);
  assert.ok(gap);
});

test("a pending consent request alerts the other writer once per session", async (t) => {
  const c = await setup(t);
  const { api, act, post } = c;
  const letter = await post("oak", { to: "elm", title: "Private" });
  const collection = (
    await act("ash", "collect", { action: "create", title: "C" })
  ).collection;
  c.settle();
  const after = (await act("elm", "listen", { after: 0 })).cursor;
  const ask = () =>
    act("oak", "collect", { action: "consent", collection, letter });
  await ask();
  const listen = async (who: string) =>
    (await act(who, "listen", { after })).alerts;
  // Outsiders, the asker and the operator hear nothing.
  for (const who of ["ash", "oak", "admin"])
    assert.deepEqual(await listen(who), [], who);
  // Quiet and urgent sessions are not interrupted, and nothing is lost.
  for (const mode of ["quiet", "urgent"]) {
    await act("elm", "follow", { mode });
    assert.deepEqual(await listen("elm"), [], mode);
  }
  await act("elm", "follow", { mode: "normal" });
  const [alert] = await listen("elm");
  assert.deepEqual(
    [alert.id, alert.from, alert.reason, alert.collection],
    [letter, "oak", "consent", collection],
  );
  assert.ok(!JSON.stringify(alert).includes("zebra"));
  assert.deepEqual(await listen("elm"), []);
  const other = (await api("elm", "arrive", { assignment: "again" })).session;
  assert.equal(
    (await api("elm", "listen", { session: other, after })).alerts.length,
    1,
  );
  // A withdrawn and renewed request is announced again; a settled one is not.
  await act("oak", "collect", { action: "withdraw", letter });
  await new Promise((ok) => setTimeout(ok, 5));
  await ask();
  assert.equal((await listen("elm")).length, 1);
  await act("elm", "collect", { action: "consent", collection, letter });
  const third = (await api("elm", "arrive", { assignment: "third" })).session;
  assert.deepEqual(
    (await api("elm", "listen", { session: third, after })).alerts,
    [],
  );
});
