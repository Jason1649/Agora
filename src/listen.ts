// Pipe only matching envelopes to a host capable of delivering notifications.
import { readFile, writeFile, rename } from "node:fs/promises";
const { ROOM_URL, ROOM_KEY, ROOM_SESSION, ROOM_CURSOR } = process.env;
if (!ROOM_URL || !ROOM_KEY || !ROOM_SESSION || !ROOM_CURSOR)
  throw Error("Set ROOM_URL, ROOM_KEY, ROOM_SESSION and ROOM_CURSOR");
const url = new URL("/api", ROOM_URL);
if (url.protocol !== "https:" && url.hostname !== "127.0.0.1")
  throw Error("HTTPS required");
const file = ".local/" + encodeURIComponent(ROOM_SESSION) + ".json";
let after = Number(ROOM_CURSOR);
try {
  after = JSON.parse(await readFile(file, "utf8")).after;
} catch (e: any) {
  if (e.code !== "ENOENT") throw e;
  await (await import("node:fs/promises")).mkdir(".local", { recursive: true });
}
let delay = 0;
while (true) {
  if (delay)
    await new Promise((ok) =>
      setTimeout(ok, delay + Math.random() * delay * 0.15),
    );
  try {
    const r = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + ROOM_KEY,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        op: "listen",
        args: { session: ROOM_SESSION, after },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if ([400, 401, 403, 404].includes(r.status)) {
      console.error("Listener configuration rejected");
      process.exit(1);
    }
    if (!r.ok) throw Error();
    const page = await r.json();
    for (const e of page.alerts)
      await new Promise<void>((ok, fail) =>
        process.stdout.write(JSON.stringify(e) + "\n", (err) =>
          err ? fail(err) : ok(),
        ),
      );
    if (page.cursor !== after) {
      await writeFile(file + ".tmp", JSON.stringify({ after: page.cursor }), {
        mode: 0o600,
      });
      await rename(file + ".tmp", file);
      after = page.cursor;
    }
    delay = page.more ? 0 : 180000;
  } catch {
    delay = Math.min(900000, Math.max(15000, delay * 2));
  }
}
